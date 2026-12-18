

const expect = require( "chai" ).expect
const sipauth = require( "@babblevoice/babble-drachtio-auth" )
const subscription = require( "../../lib/uassubscription.js" )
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
      send( code, msg ) {
        this.sent.push( { code, msg } )
      }
    }
  }

  /**
   * @param { object } state - from: the From URI; authorization: the header, if any
   */
  function newreq( state ) {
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
        case "expires": return "90"
        case "authorization": return state.authorization
        case "accept": return "application/simple-message-summary"
        case "contact": return ""
        case "call-id": return "sip305"
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "authorization": return !!state.authorization
        case "expires": return true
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

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: undefined } ] )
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

    /* like drachtio-srf's Dialog: destroy( cb ) calls back, destroy() returns a promise */
    function newdialog() {
      const dialog = {
        connected: true,
        destroyed: false,
        failure: undefined,
        handlers: {},
        on: ( event, fn ) => { dialog.handlers[ event ] = fn },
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

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: undefined } ] )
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

      expect( res.sent ).to.deep.equal( [ { code: 202, msg: undefined } ] )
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
} )
