

const expect = require( "chai" ).expect
const EventEmitter = require( "events" )
const sipauth = require( "@babblevoice/babble-drachtio-auth" )
const subscription = require( "../../lib/uassubscription.js" )
const uassubscribe = require( "../../lib/uassubscribe.js" )
const store = require( "../../lib/uasstore.js" )

describe( "subscription.spec.js", function() {

  beforeEach( () => {
    store.clear()
  } )

  /* bob@biloxi.com, the phone the specs below subscribe from */
  const username = "bob"
  const password = "zanzibar"
  const realm = "biloxi.com"
  const uri = "sip:bob@biloxi.com"

  /* like a drachtio-srf res */
  function newres() {
    return {
      sent: [],
      get finalResponseSent() {
        return this.sent.some( ( s ) => 200 <= s.code )
      },
      /* opts, such as headers after a reason phrase, kept only when given */
      send( code, msg, opts ) {
        this.sent.push( undefined === opts ? { code, msg } : { code, msg, opts } )
      }
    }
  }

  /**
   * @param { object } state - from: the From URI; authorization: the header,
   * if any; expires: the Expires header, "90" if not given, null for none
   */
  function newreq( state ) {
    const expires = undefined === state.expires ? "90" : state.expires
    return {
      uri: state.requri || uri,
      msg: { uri: state.requri || uri, method: "SUBSCRIBE" },
      source_address: "10.0.0.6",
      source_port: 5060,
      getParsedHeader: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "contact": return [ { params: {} } ]
        case "from": return { uri: state.from }
        }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return expires ?? undefined
        case "authorization": return state.authorization
        case "accept": return "application/simple-message-summary"
        case "contact": return ""
        case "call-id": return "sip305"
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "authorization": return !!state.authorization
        case "expires": return null !== expires
        case "contact": return true
        case "call-id": return true
        case "accept": return true
        case "from": return true
        default: return false
        }
      }
    }
  }

  /* An answer to the challenge with its nonce and opaque: what makes it
    stale is the nonce having been used too often, not the digest. */
  function answer( auth, nc ) {
    return `Digest username="${username}", realm="${realm}", nonce="${auth._nonce}", uri="${uri}", ` +
      `qop=auth, algorithm=MD5, nc=${nc}, cnonce="0a4f113b", response="00", opaque="${auth._opaque}"`
  }

  /* An answer to the challenge that is right */
  function signed( auth, nc ) {
    const digest = auth.calcauthhash( username, password, realm, uri, "SUBSCRIBE", "0a4f113b", nc )
    return answer( auth, nc ).replace( "response=\"00\"", `response="${digest}"` )
  }

  /**
   * @param { object } [ dialog ] - what srf.createUAS resolves to
   * @param { object } [ extra ] - added to the options
   */
  function newoptions( dialog, extra = {} ) {
    return {
      userlookup: async ( username, realm ) => ( { username, secret: password, realm } ),
      proxy: false,
      authtimeout: 60000,
      srf: { createUAS: async () => dialog },
      em: { emit: () => {} },
      ...extra
    }
  }

  /* like drachtio-srf's Dialog: destroy( cb ) calls back, destroy() returns a promise */
  function newdialog() {
    const dialog = {
      connected: true,
      destroyed: false,
      failure: undefined,
      handlers: {},
      requests: [],
      on: ( event, fn ) => { dialog.handlers[ event ] = fn },
      /* the requests we send in the dialog, each answered 200 */
      request: async ( opts ) => {
        dialog.requests.push( opts )
        return { msg: { status: 200 } }
      },
      destroy: ( cb ) => {
        dialog.destroyed = true
        dialog.connected = false
        if( cb ) {
          cb( dialog.failure )
          return dialog
        }
        return dialog.failure ? Promise.reject( dialog.failure ) : Promise.resolve()
      }
    }
    return dialog
  }

  /**
   * Collect, until stop(), the promises nobody catches and what is logged
   * with console.error.
   */
  function watchfailures() {
    const unhandled = []
    const logged = []
    const onunhandled = ( reason ) => unhandled.push( reason )
    const consoleerror = console.error
    process.on( "unhandledRejection", onunhandled )
    console.error = ( ...args ) => logged.push( args )

    return {
      unhandled,
      logged,
      /* a promise nobody catches is reported once the microtasks have run */
      stop: async () => {
        await new Promise( ( resolve ) => setImmediate( resolve ) )
        console.error = consoleerror
        process.off( "unhandledRejection", onunhandled )
      }
    }
  }

  /**
   * A phone's subscription, challenged, answered and in its dialog.
   * @param { object } [ extra ] - added to the options
   */
  async function subscribed( extra = {} ) {
    const dialog = newdialog()
    const state = { from: uri }
    const req = newreq( state )
    let res = newres()
    const oursub = subscription.create( req, res, newoptions( dialog, extra ) )
    expect( res.sent[ 0 ].code ).to.equal( 401 )

    state.authorization = signed( oursub._auth, "00000001" )
    res = newres()
    expect( await oursub._update( req, res ) ).to.be.true
    expect( dialog.handlers.subscribe ).to.be.a( "function" )
    return { oursub, dialog }
  }

  it( "create - expires in contact", async function() {

    let code
    const req = {
      uri: "sip:1000@mydomain.com",
      getParsedHeader: ( hdr ) => {

        switch( hdr.toLowerCase() ) {
        case "contact":
          return [
            {
              params: {
                expires: 60
              }
            }
          ]

        case "from":
          return {
            uri: "sip:1000@mydomain.com"
          }
        }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return "60"
        case "contact": return ""
        case "call-id": return "123"
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return true
        case "contact": return true
        case "call-id": return true
        case "from": return true
        }
        return false
      }
    }

    const res = {
      send: async ( c /*, s */ ) => {
        code = c
      }
    }

    const options = {
      userlookup: async ( /* username, realm */ ) => {
      },
      proxy: false
    }

    const oursub = subscription.create( req, res, options )

    expect( code ).to.equal( 401 )
    expect( oursub.expires ).to.equal( 60 )

    oursub.destroy()
  } )

  it( "create - expires in header", async function() {

    let code
    const req = {
      uri: "sip:1000@mydomain.com",
      getParsedHeader: ( hdr ) => {

        switch( hdr.toLowerCase() ) {
        case "contact":
          return [
            {
              params: {
              }
            }
          ]

        case "from":
          return {
            uri: "sip:1000@mydomain.com"
          }
        }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return "30"
        case "contact": return ""
        case "call-id": return "123"
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return true
        case "contact": return true
        case "call-id": return true
        case "from": return true
        }
        return false
      }
    }

    const res = {
      send: async ( c ) => {
        code = c
      }
    }

    const options = {
      userlookup: async ( /* username, realm */ ) => {
      },
      proxy: false
    }

    const oursub = subscription.create( req, res, options )

    expect( code ).to.equal( 401 )
    expect( oursub.expires ).to.equal( 30 )

    oursub.destroy()
  } )


  it( "create - callid search", async function() {

    let code
    const req = {
      uri: "sip:1000@mydomain.com",
      source_address: "192.168.0.2",
      source_port: "5444",
      getParsedHeader: ( hdr ) => {

        switch( hdr.toLowerCase() ) {
        case "contact":
          return [
            {
              params: {
                expires: 60
              }
            }
          ]

        case "from":
          return {
            uri: "sip:1000@mydomain.com"
          }
        }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return "60"
        case "call-id": return "656565"
        case "contact": return ""
        }
      },
      has: ( hdr )=> {
        switch( hdr.toLowerCase() ) {
        case "expires": return true
        case "contact": return true
        case "call-id": return true
        case "from": return true
        }
        return false
      }
    }

    const res = {
      send: async ( c ) => {
        code = c
      }
    }

    const options = {
      userlookup: async ( /* username, realm */ ) => {
      },
      proxy: false
    }

    const oursub = subscription.create( req, res, options )

    expect( code ).to.equal( 401 )
    expect( oursub.expires ).to.equal( 60 )
    // @ts-ignore
    expect( oursub._fqcallid ).to.equal( "656565@192.168.0.2:5444" )

    expect( store.get( "656565@192.168.0.2:5444" ).callid ).to.equal( "656565" )
    expect( store.stats().bycallid ).to.equal( 1 )

    oursub.destroy()

    expect( store.get( "656565@192.168.0.2:5444" ) ).to.be.false
    expect( store.stats().bycallid ).to.equal( 0 )
  } )


  it( "create and fail auth", async function() {

    let code
    const answered = { authorization: undefined }
    const req = {
      uri: "sip:1000@mydomain.com",
      getParsedHeader: ( hdr ) => {

        switch( hdr.toLowerCase() ) {
        case "contact":
          return [
            {
              params: {
              }
            }
          ]

        case "from":
          return {
            uri: "sip:1000@mydomain.com"
          }
        }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return "30"
        case "contact": return ""
        case "call-id": return "123"
        case "authorization": return answered.authorization
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "authorization": return !!answered.authorization
        case "expires": return true
        case "contact": return true
        case "call-id": return true
        case "from": return true
        }
        return false
      }
    }

    const res = {
      send: async ( c ) => {
        code = c
      }
    }

    const options = {
      userlookup: async ( /* username, realm */ ) => {
      },
      proxy: false
    }

    const oursub = subscription.create( req, res, options )

    expect( code ).to.equal( 401 )
    expect( oursub.expires ).to.equal( 30 )

    /* an answer to our challenge, from a user the lookup does not find */
    answered.authorization = `Digest username="1000", realm="mydomain.com", nonce="${oursub._auth._nonce}", ` +
      `opaque="${oursub._auth._opaque}", ` +
      'uri="sip:1000@mydomain.com", qop=auth, algorithm=MD5, nc=00000001, cnonce="0a4f113b", response="00"'
    await oursub._update( req, res )

    expect( code ).to.equal( 403 )
    /* the sub will now be destroyed as auth has failed */
  } )

  it( "create and pass auth", async function() {
    const username = "bob"
    const password = "zanzibar"
    const realm = "biloxi.com"
    const uri = "sip:bob@biloxi.com"
    const cnonce = "0a4f113b"
    const method = "SUBSCRIBE"

    const a = sipauth.create()
    const digest = a.calcauthhash( username, password, realm, uri, method, cnonce, "00000001" )

    const authstr = `Digest username="bob",
realm="${realm}",
nonce="${a._nonce}",
uri="${uri}",
qop=auth,
algorithm=MD5,
nc=00000001,
cnonce="${cnonce}",
response="${digest}",
opaque="${a._opaque}"`

    let code
    let haveauth = false
    const req = {
      uri,
      msg: { uri, method },
      getParsedHeader: ( hdr ) => {

        switch( hdr.toLowerCase() ) {
        case "contact":
          return [
            {
              params: {
              }
            }
          ]

        case "from":
          return {
            uri
          }
        }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return "90"
        case "authorization": return authstr
        case "accept": return "application/simple-message-summary"
        case "contact": return ""
        case "call-id": return "123"
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "authorization": {
          if( !haveauth ) return false
          return true
        }
        case "expires": return true
        case "contact": return true
        case "call-id": return true
        case "accept": return true
        case "from": return true
        default:
          return false
        }
      }
    }

    const res = {
      send: async ( c, /* e */ ) => {
        code = c
      }
    }

    const emited = {}
    const options = {
      userlookup: async ( username, realm ) => {
        return {
          username,
          secret: password,
          realm
        }
      },
      proxy: false,
      srf: {
        createUAS: () => {
          /* create UAS sends 202 */
          code = 202
          return {
            on: () => {},
            destroy: () => {}

          }
        }
      },
      em: {
        emit: ( e, info ) => {
          emited.e = e
          emited.info = info
        }
      }
    }

    const oursub = subscription.create( req, res, options )
    haveauth = true

    expect( code ).to.equal( 401 )
    expect( oursub.expires ).to.equal( 90 )

    oursub._auth._opaque = a._opaque
    oursub._auth._nonce = a._nonce

    await oursub._update( req, res )
    expect( code ).to.equal( 202 )


    expect( store.get( username + "@" + realm ).size ).to.equal( 1 )

    oursub.destroy()

    expect( store.get( username + "@" + realm ) ).to.be.false

    /* We MUST emit an event */
    expect( emited.e ).to.equal( "presence.voicemail.in" )
    expect( emited.info.contenttype ).to.equal( "application/simple-message-summary" )
    expect( emited.info.entity ).to.equal( "bob@biloxi.com" )
    expect( emited.info.expires ).to.equal( 90 )
  } )


  it( "create and pass auth but bad accept", async function() {
    const username = "bob"
    const password = "zanzibar"
    const realm = "biloxi.com"
    const uri = "sip:bob@biloxi.com"
    const cnonce = "0a4f113b"
    const method = "SUBSCRIBE"

    const a = sipauth.create()
    const digest = a.calcauthhash( username, password, realm, uri, method, cnonce, "00000001" )

    const authstr = `Digest username="bob",
realm="${realm}",
nonce="${a._nonce}",
uri="${uri}",
qop=auth,
algorithm=MD5,
nc=00000001,
cnonce="${cnonce}",
response="${digest}",
opaque="${a._opaque}"`

    let code
    let haveauth = false
    const req = {
      uri,
      msg: { uri, method },
      getParsedHeader: ( hdr ) => {

        switch( hdr.toLowerCase() ) {
        case "contact":
          return [
            {
              params: {
              }
            }
          ]

        case "from":
          return {
            uri
          }
        }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "expires": return "90"
        case "authorization": return authstr
        case "accept": return "application/nonsense"
        case "call-id": return "123"
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "authorization": {
          if( !haveauth ) return false
          return true
        }
        case "expires": return true
        case "contact": return true
        case "call-id": return true
        case "accept": return true
        case "from": return true

        default:
          return false
        }
      }
    }

    const res = {
      send: async ( c ) => {
        code = c
      }
    }

    const options = {
      userlookup: async ( username, realm ) => {
        return {
          username,
          secret: password,
          realm
        }
      },
      proxy: false,
      srf: {
        createUAS: () => {
          /* create UAS sends 202 */
          code = 202
          return {
            on: () => {},
            destroy: () => {}

          }
        }
      },
    }

    const oursub = subscription.create( req, res, options )

    expect( code ).to.equal( 401 )
    expect( oursub.expires ).to.equal( 90 )

    oursub._auth._opaque = a._opaque
    oursub._auth._nonce = a._nonce

    haveauth = true
    await oursub._update( req, res )
    expect( code ).to.equal( 406 )

  } )

  describe( "a From with no realm (SIP-305)", function() {

    /*
      A phone set up with SIP domain "biloxi" rather than "biloxi.com". Auth
      cannot challenge it, so the phone gets 403 (from auth 1.3.2, or from us
      with an older auth) and the subscription does not wait for an answer
      that will not come.
    */
    it( "a new SUBSCRIBE gets 403 at once and is not kept", function() {
      const res = newres()
      const oursub = subscription.create( newreq( { from: "sip:bob@biloxi" } ), res, newoptions() )

      expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Unknown domain" } ] )
      expect( oursub._timers.subauth ).to.be.undefined
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
    } )

    it( "a stale nonce answered from a From with no realm ends the subscription", async function() {
      const state = { from: uri }
      const req = newreq( state )
      let res = newres()
      const oursub = subscription.create( req, res, newoptions() )

      expect( res.sent[ 0 ].code ).to.equal( 401 )
      expect( oursub._timers.subauth ).to.not.be.undefined
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )

      state.authorization = answer( oursub._auth, "00000001" )
      state.from = "sip:bob@biloxi"
      oursub._auth._maxcnonces = -1

      res = newres()
      expect( await oursub._update( req, res ) ).to.be.false

      expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Unknown domain" } ] )
      expect( oursub._timers.subauth ).to.be.undefined
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
    } )

    it( "a stale nonce on a re-SUBSCRIBE from a From with no realm ends the dialog", async function() {
      const handlers = {}
      let dialogdestroyed = false
      const dialog = {
        connected: true,
        on: ( event, fn ) => { handlers[ event ] = fn },
        destroy: () => { dialogdestroyed = true }
      }

      /* subscribe and auth properly */
      const a = sipauth.create()
      const state = { from: uri }
      const req = newreq( state )
      const oursub = subscription.create( req, newres(), newoptions( dialog ) )
      oursub._auth._nonce = a._nonce
      oursub._auth._opaque = a._opaque
      const digest = a.calcauthhash( username, password, realm, uri, "SUBSCRIBE", "0a4f113b", "00000001" )
      state.authorization = answer( a, "00000001" ).replace( "response=\"00\"", `response="${digest}"` )

      expect( await oursub._update( req, newres() ) ).to.be.true
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
      expect( handlers.subscribe ).to.be.a( "function" )

      /* then refresh it in the dialog, stale, from a From with no realm */
      const refresh = newreq( { from: "sip:bob@biloxi", authorization: answer( oursub._auth, "00000002" ) } )
      oursub._auth._maxcnonces = -1
      const res = newres()
      handlers.subscribe( refresh, res )

      expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Unknown domain" } ] )
      expect( oursub._timers.subauth ).to.be.undefined
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
      expect( dialogdestroyed ).to.be.true
    } )

    it( "a stale re-SUBSCRIBE answered in time keeps the subscription", async function() {
      const handlers = {}
      let dialogdestroyed = false
      const dialog = {
        connected: true,
        on: ( event, fn ) => { handlers[ event ] = fn },
        destroy: () => { dialogdestroyed = true }
      }

      /* subscribe and auth properly */
      const a = sipauth.create()
      const state = { from: uri }
      const req = newreq( state )
      const oursub = subscription.create( req, newres(), newoptions( dialog ) )
      oursub._auth._nonce = a._nonce
      oursub._auth._opaque = a._opaque
      let digest = a.calcauthhash( username, password, realm, uri, "SUBSCRIBE", "0a4f113b", "00000001" )
      state.authorization = answer( a, "00000001" ).replace( "response=\"00\"", `response="${digest}"` )
      expect( await oursub._update( req, newres() ) ).to.be.true

      /* the refresh is stale, so it is challenged again */
      const refresh = { from: uri, authorization: answer( oursub._auth, "00000002" ) }
      oursub._auth._maxcnonces = -1
      let res = newres()
      handlers.subscribe( newreq( refresh ), res )
      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 401 )
      expect( oursub._timers.subauth ).to.not.be.undefined

      /* and the phone answers the new nonce in time */
      oursub._auth._maxcnonces = 50
      digest = oursub._auth.calcauthhash( username, password, realm, uri, "SUBSCRIBE", "0a4f113b", "00000001" )
      refresh.authorization = answer( oursub._auth, "00000001" ).replace( "response=\"00\"", `response="${digest}"` )
      res = newres()
      handlers.subscribe( newreq( refresh ), res )

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: { headers: { "Expires": "90" } } } ] )
      expect( oursub._timers.subauth ).to.be.undefined
      expect( dialogdestroyed ).to.be.false
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
      oursub.destroy()
    } )

    describe( "whatever auth sends", function() {

      /* auth 1.3.2 sends 400 or 403 itself when it cannot challenge, older
        versions send nothing: either way the phone gets one final response */
      const requestauth = sipauth.prototype.requestauth
      afterEach( () => {
        sipauth.prototype.requestauth = requestauth
      } )

      it( "403 from us when auth sent nothing", function() {
        sipauth.prototype.requestauth = () => false
        const res = newres()
        const oursub = subscription.create( newreq( { from: "sip:bob@biloxi" } ), res, newoptions() )

        expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Unknown domain" } ] )
        expect( oursub._timers.subauth ).to.be.undefined
        expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
      } )

      it( "nothing more from us when auth sent its own", function() {
        sipauth.prototype.requestauth = ( req, res ) => {
          res.send( 400 )
          return false
        }
        const res = newres()
        const oursub = subscription.create( newreq( { from: "sip:bob@biloxi" } ), res, newoptions() )

        expect( res.sent ).to.deep.equal( [ { code: 400, msg: undefined } ] )
        expect( oursub._timers.subauth ).to.be.undefined
        expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
      } )
    } )

    it( "a mixed-case domain is subscribed to under its lower-case name", async function() {
      /* the phone authenticates in realm "biloxi.com" (auth 1.3.2 lower-cases
        a mixed-case From too) and subscribes to sip:bob@Biloxi.COM */
      const a = sipauth.create()
      const state = { from: uri, requri: "sip:bob@Biloxi.COM" }
      const req = newreq( state )
      const oursub = subscription.create( req, newres(), newoptions( { on: () => {}, destroy: () => {} } ) )
      oursub._auth._nonce = a._nonce
      oursub._auth._opaque = a._opaque
      const digest = a.calcauthhash( username, password, realm, uri, "SUBSCRIBE", "0a4f113b", "00000001" )
      state.authorization = answer( a, "00000001" ).replace( "response=\"00\"", `response="${digest}"` )

      const res = newres()
      expect( await oursub._update( req, res ) ).to.be.true
      expect( res.sent.map( ( s ) => s.code ) ).to.not.include( 403 )
      expect( store.get( "bob@biloxi.com" ).size ).to.equal( 1 )
      oursub.destroy()
    } )

    it( "a From with a realm is still challenged and kept", function() {
      const res = newres()
      const oursub = subscription.create( newreq( { from: "sip:bob@Biloxi.com" } ), res, newoptions() )

      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 401 )
      expect( oursub._timers.subauth ).to.not.be.undefined
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
      oursub.destroy()
    } )
  } )

  describe( "a SUBSCRIBE that answers no challenge (SIP-322)", function() {

    /*
      A SUBSCRIBE with no credentials, or with ones for a nonce nobody here
      gave, is challenged with a new nonce, whether it starts the subscription
      or refreshes it in its dialog. Wrong credentials to a nonce we gave still
      end it with 403. babble-sip sets proxy false, so 401.
    */

    /**
     * Expect one 401 that carries the subscription's nonce now.
     * @param { object } res
     * @param { object } oursub
     */
    function expectchallenged( res, oursub ) {
      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 401 )
      expect( res.sent[ 0 ].msg.headers[ "WWW-Authenticate" ] ).to.include( `nonce="${oursub._auth._nonce}"` )
      expect( oursub._timers.subauth ).to.not.be.undefined
    }

    /* clear the timers of any subscription a spec leaves */
    afterEach( () => {
      const subs = store.get( "bob@biloxi.com" )
      if( subs ) subs.forEach( ( sub ) => sub.destroy() )
    } )

    it( "a refresh with no credentials is challenged, and kept once the phone answers", async function() {
      const { oursub, dialog } = await subscribed()
      const usednonce = oursub._auth._nonce

      const refresh = { from: uri }
      let res = newres()
      dialog.handlers.subscribe( newreq( refresh ), res )

      expectchallenged( res, oursub )
      expect( oursub._auth._nonce ).to.not.equal( usednonce )
      expect( dialog.destroyed ).to.be.false
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )

      /* the phone answers the new nonce, counting nc from 1 */
      refresh.authorization = signed( oursub._auth, "00000001" )
      res = newres()
      dialog.handlers.subscribe( newreq( refresh ), res )

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: { headers: { "Expires": "90" } } } ] )
      expect( oursub._timers.subauth ).to.be.undefined
      expect( dialog.destroyed ).to.be.false
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
    } )

    it( "a refresh with credentials for a nonce nobody here gave is challenged", async function() {
      const { oursub, dialog } = await subscribed()

      const res = newres()
      dialog.handlers.subscribe( newreq( { from: uri, authorization: signed( sipauth.create(), "00000001" ) } ), res )

      expectchallenged( res, oursub )
      expect( dialog.destroyed ).to.be.false
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
    } )

    it( "a refresh that answers the registrar's challenge is checked with the registrar's auth", async function() {
      /* as the registrar's challenge to the phone's REGISTER left it */
      const regauth = sipauth.create()
      regauth._realm = realm
      const registrar = {
        getauth: ( req ) => regauth.equal( sipauth.parseauthheaders( req ) ) ? regauth : undefined
      }
      const { oursub, dialog } = await subscribed( { registrar } )

      const res = newres()
      dialog.handlers.subscribe( newreq( { from: uri, authorization: signed( regauth, "00000001" ) } ), res )

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: { headers: { "Expires": "90" } } } ] )
      expect( oursub._auth ).to.equal( regauth )
      expect( dialog.destroyed ).to.be.false
    } )

    it( "a refresh with wrong credentials to our nonce still gets 403 and ends", async function() {
      const { oursub, dialog } = await subscribed()

      const res = newres()
      dialog.handlers.subscribe( newreq( { from: uri, authorization: answer( oursub._auth, "00000002" ) } ), res )

      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 403 )
      expect( dialog.destroyed ).to.be.true
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
    } )

    it( "a refresh challenged and never answered ends at authtimeout", async function() {
      const { oursub, dialog } = await subscribed( { authtimeout: 20 } )

      const res = newres()
      dialog.handlers.subscribe( newreq( { from: uri } ), res )
      expectchallenged( res, oursub )

      await new Promise( ( resolve ) => setTimeout( resolve, 60 ) )
      expect( dialog.destroyed ).to.be.true
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
    } )

    it( "a new SUBSCRIBE with credentials for a nonce nobody here gave is challenged, then kept", async function() {
      const dialog = newdialog()
      const state = { from: uri, authorization: signed( sipauth.create(), "00000001" ) }
      const req = newreq( state )
      let res = newres()
      const oursub = subscription.create( req, res, newoptions( dialog ) )

      expectchallenged( res, oursub )

      state.authorization = signed( oursub._auth, "00000001" )
      res = newres()
      expect( await oursub._update( req, res ) ).to.be.true
      expect( oursub._timers.subauth ).to.be.undefined
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
    } )

    it( "a SUBSCRIBE resent after a 423 with the old nonce is a new subscription, challenged with a new nonce, then kept", async function() {
      /* Zoiper and Yealink phones do this. Their answer to our challenge asks
        for under 90 s, and the 423 ends the subscription. They send the
        SUBSCRIBE again on the same Call-ID, with a longer Expires and the
        nonce they had, counting nc on. That nonce went with the subscription. */
      const dialog = newdialog()
      const options = newoptions( dialog, {
        srf: {
          createUAS: async ( req, res, opts ) => {
            res.send( 202, { headers: opts.headers } )
            return dialog
          }
        },
        em: new EventEmitter(),
        registrar: { getauth: () => undefined }
      } )
      const onsubscribe = uassubscribe.use( options )
      const fqcallid = subscription.getfqcallid( newreq( { from: uri } ) )

      /* through the SUBSCRIBE handler, as drachtio sends them */
      const send = async ( state ) => {
        const req = newreq( state )
        req.method = "SUBSCRIBE"
        const res = newres()
        onsubscribe( req, res, () => { throw new Error( "not a SUBSCRIBE" ) } )
        await new Promise( ( resolve ) => setImmediate( resolve ) )
        return res
      }

      let res = await send( { from: uri, expires: "60" } )
      const first = store.get( fqcallid )
      expectchallenged( res, first )

      res = await send( { from: uri, expires: "60", authorization: signed( first._auth, "00000001" ) } )
      expect( res.sent ).to.deep.equal( [ {
        code: 423,
        msg: "Interval Too Brief",
        opts: { headers: { "Min-Expires": "90" } }
      } ] )
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )

      /* the resend: right for the old nonce, so on main it got 403 */
      res = await send( { from: uri, expires: "90", authorization: signed( first._auth, "00000002" ) } )
      const second = store.get( fqcallid )
      expect( second ).to.not.equal( first )
      expectchallenged( res, second )
      expect( second._auth._nonce ).to.not.equal( first._auth._nonce )

      res = await send( { from: uri, expires: "90", authorization: signed( second._auth, "00000001" ) } )
      expect( res.sent ).to.deep.equal( [ {
        code: 202,
        msg: { headers: { "Accept": "application/simple-message-summary", "Expires": "90" } }
      } ] )
      expect( second._timers.subauth ).to.be.undefined
      expect( dialog.handlers.subscribe ).to.be.a( "function" )
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
    } )

    it( "ending the dialog leaves no promise unhandled, and logs a failure", async function() {
      const { oursub, dialog } = await subscribed()
      dialog.failure = new Error( "no answer to the NOTIFY" )

      const failures = watchfailures()
      try {
        oursub.destroy()
      } finally {
        await failures.stop()
      }

      expect( dialog.destroyed ).to.be.true
      expect( failures.unhandled ).to.be.empty
      expect( failures.logged ).to.deep.equal( [ [ "Failed to end SUBSCRIBE dialog", dialog.failure ] ] )
    } )
  } )

  describe( "the Expires a SUBSCRIBE is granted (SIP-327)", function() {

    /*
      The 2xx to a SUBSCRIBE, first or refresh, carries the Expires granted,
      at most 3600 s (RFC 6665 3.1.1). The subscription ends that long after
      the last SUBSCRIBE granted one, and our NOTIFYs say so. A refresh
      refused for its Expires leaves the subscription as it was (RFC 6665
      4.1.2.2).
    */

    /**
     * Hold, until restore(), the timers set with setTimeout: none fires unless
     * the spec fires it. mocha keeps its own setTimeout.
     */
    function holdtimers() {
      const held = new Set()
      const settimeout = global.setTimeout
      const cleartimeout = global.clearTimeout
      global.setTimeout = ( fn, ms ) => {
        const timer = { fn, ms }
        held.add( timer )
        return timer
      }
      global.clearTimeout = ( timer ) => { held.delete( timer ) }

      return {
        held,
        /* the timers set to fire after s seconds */
        after: ( s ) => [ ...held ].filter( ( timer ) => s * 1000 === timer.ms ),
        fire: ( timer ) => {
          held.delete( timer )
          timer.fn()
        },
        restore: () => {
          global.setTimeout = settimeout
          global.clearTimeout = cleartimeout
        }
      }
    }

    let timers
    beforeEach( () => {
      timers = holdtimers()
    } )
    afterEach( () => {
      timers.restore()
    } )

    /**
     * A refresh in the dialog, with credentials that answer our challenge.
     * @param { object } oursub
     * @param { object } dialog
     * @param { string | null } expires - the Expires header, null for none
     * @returns { object } - the res it was sent
     */
    function refresh( oursub, dialog, expires ) {
      const res = newres()
      dialog.handlers.subscribe( newreq( { from: uri, authorization: signed( oursub._auth, "00000002" ), expires } ), res )
      return res
    }

    /**
     * A first SUBSCRIBE, challenged and answered, with createUAS sending the
     * 2xx as drachtio-srf's does: with the headers we give it.
     * @param { string } expires - the Expires header
     * @returns { Promise< object > } - the subscription, the res the answer was sent, and what was emitted
     */
    async function firstsubscribe( expires ) {
      const dialog = newdialog()
      const emitted = []
      const options = newoptions( dialog, {
        srf: {
          createUAS: async ( req, res, opts ) => {
            res.send( 202, { headers: opts.headers } )
            return dialog
          }
        },
        em: { emit: ( event, info ) => emitted.push( info ) }
      } )

      const state = { from: uri, expires }
      const req = newreq( state )
      const oursub = subscription.create( req, newres(), options )

      state.authorization = signed( oursub._auth, "00000001" )
      const res = newres()
      expect( await oursub._update( req, res ) ).to.be.true
      return { oursub, res, emitted }
    }

    it( "a refresh restarts the expiry timer, its 202 carries Expires, and our NOTIFYs follow it", async function() {
      const { oursub, dialog } = await subscribed()
      const [ first ] = timers.after( 90 )
      expect( first ).to.not.be.undefined

      const res = refresh( oursub, dialog, "120" )

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: { headers: { "Expires": "120" } } } ] )
      /* the first SUBSCRIBE's Expires no longer ends it */
      expect( timers.held.has( first ) ).to.be.false
      expect( timers.held.size ).to.equal( 1 )
      expect( timers.after( 120 ) ).to.have.lengthOf( 1 )
      expect( oursub.expires ).to.equal( 120 )
      expect( dialog.destroyed ).to.be.false

      await oursub.notifyvoicemail( { new: 1, old: 0, newurgent: 0, oldurgent: 0, entity: "bob@biloxi.com", reason: "change" } )
      expect( dialog.requests ).to.have.lengthOf( 1 )
      expect( dialog.requests[ 0 ].headers[ "Subscription-State" ] ).to.equal( "active;expires=120" )

      /* and it ends when the refresh's Expires runs out */
      timers.fire( timers.after( 120 )[ 0 ] )
      expect( dialog.destroyed ).to.be.true
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
    } )

    it( "a refresh asking for over 3600 s is granted 3600", async function() {
      const { oursub, dialog } = await subscribed()

      const res = refresh( oursub, dialog, "7200" )

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: { headers: { "Expires": "3600" } } } ] )
      expect( timers.held.size ).to.equal( 1 )
      expect( timers.after( 3600 ) ).to.have.lengthOf( 1 )
      expect( oursub.expires ).to.equal( 3600 )
    } )

    it( "a refresh under 90 s gets 423 with Min-Expires, and the subscription is left as it was", async function() {
      const { oursub, dialog } = await subscribed()
      const [ first ] = timers.after( 90 )

      const res = refresh( oursub, dialog, "30" )

      expect( res.sent ).to.deep.equal( [ {
        code: 423,
        msg: "Interval Too Brief",
        opts: { headers: { "Min-Expires": "90" } }
      } ] )
      expect( timers.held.has( first ) ).to.be.true
      expect( timers.held.size ).to.equal( 1 )
      expect( oursub.expires ).to.equal( 90 )
      expect( dialog.destroyed ).to.be.false
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
    } )

    it( "a refresh with no Expires gets 400, and the subscription is left as it was", async function() {
      const { oursub, dialog } = await subscribed()
      const [ first ] = timers.after( 90 )

      const res = refresh( oursub, dialog, null )

      expect( res.sent ).to.deep.equal( [ { code: 400, msg: "Bad Expires" } ] )
      expect( timers.held.has( first ) ).to.be.true
      expect( timers.held.size ).to.equal( 1 )
      expect( dialog.destroyed ).to.be.false
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
    } )

    it( "a first SUBSCRIBE gets one 2xx, which carries the Expires granted", async function() {
      const { oursub, res, emitted } = await firstsubscribe( "90" )

      expect( res.sent ).to.deep.equal( [ {
        code: 202,
        msg: { headers: { "Accept": "application/simple-message-summary", "Expires": "90" } }
      } ] )
      expect( timers.after( 90 ) ).to.have.lengthOf( 1 )
      expect( oursub.expires ).to.equal( 90 )
      expect( emitted ).to.have.lengthOf( 1 )
      expect( emitted[ 0 ].expires ).to.equal( 90 )
    } )

    it( "a first SUBSCRIBE asking for over 3600 s gets one 2xx, and is granted 3600 and timed for it", async function() {
      const { oursub, res, emitted } = await firstsubscribe( "7200" )

      expect( res.sent ).to.deep.equal( [ {
        code: 202,
        msg: { headers: { "Accept": "application/simple-message-summary", "Expires": "3600" } }
      } ] )
      expect( timers.held.size ).to.equal( 1 )
      expect( timers.after( 3600 ) ).to.have.lengthOf( 1 )
      expect( oursub.expires ).to.equal( 3600 )
      expect( emitted[ 0 ].expires ).to.equal( 3600 )
    } )
  } )

  describe( "a first SUBSCRIBE that answers the registrar's challenge (SIP-340)", function() {

    /*
      Phones send their first SUBSCRIBE with the credentials of their last
      REGISTER, for the registrar's nonce. Those that pass are taken as an
      answer to our challenge would be: one 2xx, a dialog and an expiry
      timer. Those that do not leave nothing in the store without a timer to
      end it.
    */

    /* as the registrar's challenge to the phone's REGISTER left it */
    function registrarauth() {
      const regauth = sipauth.create()
      regauth._realm = realm
      return {
        regauth,
        registrar: {
          getauth: ( req ) => regauth.equal( sipauth.parseauthheaders( req ) ) ? regauth : undefined
        }
      }
    }

    /**
     * Options with createUAS sending the 2xx as drachtio-srf's does: with the
     * headers we give it.
     * @param { object } dialog
     * @param { object } [ extra ] - added to the options
     * @returns { object } - the options, and what was emitted
     */
    function sendingoptions( dialog, extra = {} ) {
      const emitted = []
      const options = newoptions( dialog, {
        srf: {
          createUAS: async ( req, res, opts ) => {
            res.send( 202, { headers: opts.headers } )
            return dialog
          }
        },
        em: { emit: ( event, info ) => emitted.push( info ) },
        ...extra
      } )
      return { options, emitted }
    }

    /* the user lookup and the dialog are made asynchronously */
    const settle = () => new Promise( ( resolve ) => setImmediate( resolve ) )

    /* clear the timers of any subscription a spec leaves */
    afterEach( () => {
      const subs = store.get( "bob@biloxi.com" )
      if( subs ) subs.forEach( ( sub ) => sub.destroy() )
    } )

    it( "gets one 2xx, its dialog and an expiry timer", async function() {
      const { regauth, registrar } = registrarauth()
      const dialog = newdialog()
      const { options, emitted } = sendingoptions( dialog, { registrar } )

      const res = newres()
      const oursub = subscription.create( newreq( { from: uri, authorization: signed( regauth, "00000001" ) } ), res, options )
      await settle()

      expect( res.sent ).to.deep.equal( [ {
        code: 202,
        msg: { headers: { "Accept": "application/simple-message-summary", "Expires": "90" } }
      } ] )
      expect( oursub._auth ).to.equal( regauth )
      expect( oursub._authed ).to.be.true
      expect( dialog.handlers.subscribe ).to.be.a( "function" )
      expect( oursub._timers.subauth ).to.be.undefined
      expect( oursub._timers.subexpire ).to.not.be.undefined
      expect( emitted ).to.have.lengthOf( 1 )
      expect( emitted[ 0 ].entity ).to.equal( "bob@biloxi.com" )
      expect( store.stats() ).to.deep.equal( { bysubscribed: 1, bycallid: 1 } )
    } )

    it( "with a wrong password gets 403 and is not kept", async function() {
      const { regauth, registrar } = registrarauth()
      const dialog = newdialog()
      const { options } = sendingoptions( dialog, { registrar } )

      const res = newres()
      subscription.create( newreq( { from: uri, authorization: answer( regauth, "00000001" ) } ), res, options )
      await settle()

      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 403 )
      expect( dialog.handlers.subscribe ).to.be.undefined
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
    } )

    it( "gets 500 and is not kept when the user lookup fails", async function() {
      const { regauth, registrar } = registrarauth()
      const failure = new Error( "lookup failed" )
      const { options } = sendingoptions( newdialog(), {
        registrar,
        userlookup: async () => { throw failure }
      } )

      const failures = watchfailures()
      const res = newres()
      try {
        subscription.create( newreq( { from: uri, authorization: signed( regauth, "00000001" ) } ), res, options )
        await settle()
      } finally {
        await failures.stop()
      }

      expect( res.sent ).to.deep.equal( [ { code: 500, msg: undefined } ] )
      expect( failures.unhandled ).to.be.empty
      expect( failures.logged ).to.deep.equal( [ [ "Failed to handle SUBSCRIBE", failure ] ] )
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
    } )
  } )

  describe( "a SUBSCRIBE refused for its credentials (SIP-343)", function() {

    /* A user we cannot find and a wrong password get the same 403, so a
      phone cannot learn from it which users exist. The log says which. */

    /**
     * A first SUBSCRIBE, challenged, then answered with credentials.
     * @param { function } credentials - the Authorization header, from the auth that challenged
     * @param { object } [ extra ] - added to the options
     * @returns { Promise< object > } - the res the answer was sent, and what was logged
     */
    async function refused( credentials, extra ) {
      const state = { from: uri }
      const req = newreq( state )
      const oursub = subscription.create( req, newres(), newoptions( newdialog(), extra ) )

      state.authorization = credentials( oursub._auth )
      const res = newres()
      const failures = watchfailures()
      try {
        expect( await oursub._update( req, res ) ).to.be.false
      } finally {
        await failures.stop()
      }

      expect( failures.unhandled ).to.be.empty
      expect( store.stats() ).to.deep.equal( { bysubscribed: 0, bycallid: 0 } )
      return { res, logged: failures.logged }
    }

    it( "a user we cannot find and a wrong password get the same 403, and the log tells them apart", async function() {
      const nouser = await refused( ( auth ) => signed( auth, "00000001" ), { userlookup: async () => undefined } )
      const wrongpassword = await refused( ( auth ) => answer( auth, "00000001" ) )

      expect( nouser.res.sent ).to.deep.equal( [ { code: 403, msg: "Forbidden" } ] )
      expect( wrongpassword.res.sent ).to.deep.equal( nouser.res.sent )
      expect( nouser.logged ).to.deep.equal( [ [ "SUBSCRIBE from 10.0.0.6:5060 refused: no user bob@biloxi.com" ] ] )
      expect( wrongpassword.logged ).to.deep.equal( [
        [ "SUBSCRIBE from 10.0.0.6:5060 refused: wrong credentials for bob@biloxi.com" ]
      ] )
    } )
  } )
} )
