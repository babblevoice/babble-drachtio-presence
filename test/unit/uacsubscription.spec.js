
const expect = require( "chai" ).expect
const sipauth = require( "@babblevoice/babble-drachtio-auth" )
const subscription = require( "../../lib/uacsubscription.js" )
const store = require( "../../lib/uacstore.js" )

describe( "uacsubscription.js", function() {

  beforeEach( () => {
    store.clear()
  } )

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
   * @param { string } from - the From URI
   * @param { string } [ authorization ] - a Proxy-Authorization header
   */
  function notify( from, authorization ) {
    return {
      msg: { uri: "sip:1000@10.0.0.6:5060", method: "NOTIFY" },
      getParsedHeader: ( hdr ) => {
        if( "from" === hdr.toLowerCase() ) return { uri: from }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "proxy-authorization": return authorization
        /* an empty NOTIFY that keeps the subscription */
        case "subscription-state": return "active;expires=3600"
        case "content-length": return "0"
        }
      },
      has: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "from": return true
        case "proxy-authorization": return !!authorization
        default: return false
        }
      }
    }
  }

  /**
   * Credentials 1000@biloxi.com would send for a NOTIFY, with a correct digest.
   * @param { object } auth - whose challenge they answer
   * @param { string } nc - e.g. "00000001"
   */
  function signed( auth, nc ) {
    const uri = "sip:1000@10.0.0.6:5060"
    const digest = auth.calcauthhash( "1000", "zanzibar", "biloxi.com", uri, "NOTIFY", "0a4f113b", nc )
    return `Digest username="1000", realm="biloxi.com", nonce="${auth._nonce}", uri="${uri}", ` +
      `qop=auth, algorithm=MD5, nc=${nc}, cnonce="0a4f113b", response="${digest}", opaque="${auth._opaque}"`
  }

  /**
   * Expect one 407 that carries the subscription's nonce now.
   * @param { object } res
   * @param { object } sub
   */
  function expectchallenged( res, sub ) {
    expect( res.sent ).to.have.lengthOf( 1 )
    expect( res.sent[ 0 ].code ).to.equal( 407 )
    expect( res.sent[ 0 ].msg.headers[ "Proxy-Authenticate" ] ).to.include( `nonce="${sub._auth._nonce}"` )
  }

  /**
   * @param { string } realm
   * @param { object } [ options ] - added to the subscription's options
   */
  async function subscribe( realm, options = {} ) {
    const handlers = {}
    /* like drachtio-srf's Dialog: destroy( cb ) calls back, destroy() returns a promise */
    const dialog = {
      destroyed: false,
      failure: undefined,
      on: ( event, fn ) => { handlers[ event ] = fn },
      destroy: ( cb ) => {
        dialog.destroyed = true
        if( cb ) {
          cb( dialog.failure )
          return dialog
        }
        return dialog.failure ? Promise.reject( dialog.failure ) : Promise.resolve()
      }
    }

    const reg = {
      uuid: "6b8f5c5e-sip305",
      contacts: [ "sip:1000@10.0.0.6:5060" ],
      auth: { username: "1000", realm },
      expiresin: 3600
    }

    const sub = subscription.create( reg, {
      proxy: true,
      srf: { createUAC: async () => dialog },
      userlookup: async ( username, realm ) => ( { username, realm, secret: "zanzibar" } ),
      ...options
    } )

    /* the dialog is made asynchronously */
    await new Promise( ( resolve ) => setImmediate( resolve ) )
    expect( store.has( reg ) ).to.be.true

    return { sub, reg, dialog, handlers }
  }

  describe( "a NOTIFY whose From has no realm (SIP-305)", function() {

    /* We subscribe to a registered phone, and challenge the NOTIFYs it sends
      us. If auth cannot challenge one, no answer will come: the phone gets
      403 (from auth 1.3.2, or from us with an older auth) and we end the
      subscription. */

    it( "gets 403 at once and ends the subscription", async function() {
      const { reg, dialog, handlers } = await subscribe( "biloxi" )

      const res = newres()
      await handlers.notify( notify( "sip:1000@biloxi" ), res )

      expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Unknown domain" } ] )
      expect( store.has( reg ) ).to.be.false
      expect( dialog.destroyed ).to.be.true
    } )

    it( "a From with a realm is still challenged and the subscription kept", async function() {
      const { reg, dialog, handlers } = await subscribe( "biloxi.com" )

      const res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com" ), res )

      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 407 )
      expect( store.has( reg ) ).to.be.true
      expect( dialog.destroyed ).to.be.false
    } )

    it( "a stale NOTIFY from a From with no realm gets 403 and ends the subscription", async function() {
      const { sub, reg, dialog, handlers } = await subscribe( "biloxi.com" )

      /* answer our nonce, but it has been used too often: it is stale */
      const authorization = `Digest username="1000", realm="biloxi.com", nonce="${sub._auth._nonce}", ` +
        "uri=\"sip:1000@10.0.0.6:5060\", qop=auth, algorithm=MD5, nc=00000001, cnonce=\"0a4f113b\", " +
        `response="00", opaque="${sub._auth._opaque}"`
      sub._auth._maxcnonces = -1

      const res = newres()
      await handlers.notify( notify( "sip:1000@biloxi", authorization ), res )

      expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Unknown domain" } ] )
      expect( store.has( reg ) ).to.be.false
      expect( dialog.destroyed ).to.be.true
    } )

    describe( "credentials from another challenge", function() {

      /* an answer to a nonce we have since replaced, say */
      const authorization = "Digest username=\"1000\", realm=\"biloxi.com\", nonce=\"0ld0ld\", " +
        "uri=\"sip:1000@10.0.0.6:5060\", qop=auth, algorithm=MD5, nc=00000001, cnonce=\"0a4f113b\", " +
        "response=\"00\", opaque=\"0ld0ld\""

      it( "are challenged with a new nonce and the subscription kept (SIP-322)", async function() {
        const { sub, reg, dialog, handlers } = await subscribe( "biloxi.com" )
        const ournonce = sub._auth._nonce

        const res = newres()
        await handlers.notify( notify( "sip:1000@biloxi.com", authorization ), res )

        expectchallenged( res, sub )
        expect( sub._auth._nonce ).to.not.equal( ournonce )
        expect( sub._auth._nonce ).to.not.equal( "0ld0ld" )
        expect( store.has( reg ) ).to.be.true
        expect( dialog.destroyed ).to.be.false
      } )

      it( "are checked against the registrar's challenge when it knows them", async function() {
        const regauth = {
          checked: 0,
          verifyauth() {
            this.checked++
            return false
          },
          get stale() { return false }
        }
        const registrar = { getauth: () => regauth }
        const { sub, reg, handlers } = await subscribe( "biloxi.com", { registrar } )

        const res = newres()
        await handlers.notify( notify( "sip:1000@biloxi.com", authorization ), res )

        expect( regauth.checked ).to.equal( 1 )
        /* taken up only once credentials for it pass (SIP-341) */
        expect( sub._auth ).to.not.equal( regauth )
        expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Bad auth stale" } ] )
        expect( store.has( reg ) ).to.be.true
      } )
    } )

    describe( "whatever auth sends", function() {

      /* auth 1.3.2 sends 400 or 403 itself when it cannot challenge, older
        versions send nothing: either way the phone gets one final response */
      const requestauth = sipauth.prototype.requestauth
      afterEach( () => {
        sipauth.prototype.requestauth = requestauth
      } )

      it( "403 from us when auth sent nothing", async function() {
        sipauth.prototype.requestauth = () => false
        const { reg, dialog, handlers } = await subscribe( "biloxi" )

        const res = newres()
        await handlers.notify( notify( "sip:1000@biloxi" ), res )

        expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Unknown domain" } ] )
        expect( store.has( reg ) ).to.be.false
        expect( dialog.destroyed ).to.be.true
      } )

      it( "nothing more from us when auth sent its own", async function() {
        sipauth.prototype.requestauth = ( req, res ) => {
          res.send( 400 )
          return false
        }
        const { reg, dialog, handlers } = await subscribe( "biloxi" )

        const res = newres()
        await handlers.notify( notify( "sip:1000@biloxi" ), res )

        expect( res.sent ).to.deep.equal( [ { code: 400, msg: undefined } ] )
        expect( store.has( reg ) ).to.be.false
        expect( dialog.destroyed ).to.be.true
      } )
    } )
  } )

  describe( "a NOTIFY with no credentials, once others were accepted (SIP-322)", function() {

    /* Credentials that answer no challenge of ours are challenged with a new
      nonce, as uassubscription does: a phone may count nc from 1 again. */

    /**
     * A subscription whose phone has answered our challenge, and sent two
     * NOTIFYs with it.
     * @param { object } [ options ] - added to the subscription's options
     */
    async function answered( options ) {
      const subscribed = await subscribe( "biloxi.com", options )
      const { sub, handlers } = subscribed

      let res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com" ), res )
      expectchallenged( res, sub )

      for( const nc of [ "00000001", "00000002" ] ) {
        res = newres()
        await handlers.notify( notify( "sip:1000@biloxi.com", signed( sub._auth, nc ) ), res )
        expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      }
      return subscribed
    }

    it( "is challenged with a new nonce, and the answer counting nc from 1 is accepted", async function() {
      const { sub, reg, dialog, handlers } = await answered()
      const usednonce = sub._auth._nonce

      let res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com" ), res )

      expectchallenged( res, sub )
      expect( sub._auth._nonce ).to.not.equal( usednonce )

      res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", signed( sub._auth, "00000001" ) ), res )

      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( store.has( reg ) ).to.be.true
      expect( dialog.destroyed ).to.be.false
    } )

    it( "is challenged by us, and the registrar's challenge left as it was, once its credentials were accepted", async function() {
      /* the registrar challenges a REGISTER with 401 */
      const regauth = sipauth.create( false )
      regauth._realm = "biloxi.com"
      const registrar = { getauth: () => regauth }
      const { sub, handlers } = await subscribe( "biloxi.com", { registrar } )

      /* a NOTIFY that answers the registrar's challenge */
      let res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", signed( regauth, "00000001" ) ), res )
      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( sub._auth ).to.equal( regauth )

      const regnonce = regauth._nonce
      const regheader = regauth._header
      regauth._realm = "registrar.example"

      res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com" ), res )

      expectchallenged( res, sub )
      expect( sub._auth ).to.not.equal( regauth )
      expect( regauth._nonce ).to.equal( regnonce )
      expect( regauth._header ).to.equal( regheader )
      expect( regauth._realm ).to.equal( "registrar.example" )
    } )
  } )

  describe( "ending the dialog (SIP-322)", function() {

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

    it( "a NOTIFY from a user we cannot find leaves no promise unhandled, and logs a failure", async function() {
      const { dialog, handlers } = await subscribe( "biloxi.com", { userlookup: async () => undefined } )
      dialog.failure = new Error( "no answer to the NOTIFY" )

      const auth = sipauth.create()
      const authorization = `Digest username="1000", realm="biloxi.com", nonce="${auth._nonce}", ` +
        `opaque="${auth._opaque}", ` +
        'uri="sip:1000@10.0.0.6:5060", qop=auth, algorithm=MD5, nc=00000001, cnonce="0a4f113b", response="00"'

      const failures = watchfailures()
      try {
        await handlers.notify( notify( "sip:1000@biloxi.com", authorization ), newres() )
      } finally {
        await failures.stop()
      }

      expect( dialog.destroyed ).to.be.true
      expect( failures.unhandled ).to.be.empty
      expect( failures.logged ).to.deep.equal( [ [ "Failed to end SUBSCRIBE dialog", dialog.failure ] ] )
    } )
  } )

  describe( "whose credentials a NOTIFY needs (SIP-341)", function() {

    /*
      The user is the one whose credentials the first NOTIFY to pass auth
      gave. Until then a NOTIFY's credentials decide nothing; after it one
      naming anyone else is refused before it is checked. Either way the
      credentials of one user are never checked against a challenge the
      registrar made to another, nor with another's password.
    */

    const passwords = { "1000": "zanzibar", "2000": "2000's password" }
    const userlookup = async ( username, realm ) => ( { username, realm, secret: passwords[ username ] } )

    /**
     * Credentials for a NOTIFY, with the digest given as username and password
     * would make it.
     * @param { object } auth - whose challenge they answer
     * @param { string } nc
     * @param { string } username
     * @param { string } password
     */
    function credentials( auth, nc, username, password ) {
      const uri = "sip:1000@10.0.0.6:5060"
      const digest = auth.calcauthhash( username, password, "biloxi.com", uri, "NOTIFY", "0a4f113b", nc )
      return `Digest username="${username}", realm="biloxi.com", nonce="${auth._nonce}", uri="${uri}", ` +
        `qop=auth, algorithm=MD5, nc=${nc}, cnonce="0a4f113b", response="${digest}", opaque="${auth._opaque}"`
    }

    /* the registrar's challenges to the REGISTERs of 1000 and 2000 */
    function registrarauths() {
      const regauths = {}
      for( const username of [ "1000", "2000" ] ) {
        regauths[ username ] = sipauth.create()
        regauths[ username ]._realm = "biloxi.com"
      }

      /* as the registrar finds one: by the username, then the nonce */
      const registrar = {
        getauth: ( req ) => {
          const authorization = sipauth.parseauthheaders( req )
          const regauth = regauths[ authorization.username ]
          if( regauth && regauth.equal( authorization ) ) return regauth
        }
      }
      return { regauths, registrar }
    }

    /**
     * The registrar's challenge, as far as checking credentials moves it on.
     * @param { object } auth
     */
    const noncestate = ( auth ) => ( { nc: auth._nc, uses: auth._nonceuses, nonce: auth._nonce } )

    it( "a first NOTIFY with wrong credentials does not decide whose a later one needs", async function() {
      const { sub, handlers } = await subscribe( "biloxi.com", { userlookup } )

      let res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com" ), res )
      expectchallenged( res, sub )

      /* someone else's username, and a password that is not theirs */
      res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", credentials( sub._auth, "00000001", "2000", "zanzibar" ) ), res )
      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 403 )

      /* the phone's own answer to our challenge */
      res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", signed( sub._auth, "00000001" ) ), res )
      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( sub._user.entity ).to.equal( "1000@biloxi.com" )
    } )

    it( "a later NOTIFY naming another user gets 403 Inconsistent, and that user's challenge from the registrar is not touched", async function() {
      const { regauths, registrar } = registrarauths()
      const { sub, reg, dialog, handlers } = await subscribe( "biloxi.com", { userlookup, registrar } )

      let res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", signed( regauths[ "1000" ], "00000001" ) ), res )
      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )

      /* 2000's nonce, with a digest 1000's password makes */
      const before = noncestate( regauths[ "2000" ] )
      res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", credentials( regauths[ "2000" ], "00000001", "2000", "zanzibar" ) ), res )

      expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Inconsistent" } ] )
      expect( noncestate( regauths[ "2000" ] ) ).to.deep.equal( before )
      expect( sub._auth ).to.equal( regauths[ "1000" ] )
      expect( sub._user.entity ).to.equal( "1000@biloxi.com" )

      /* the subscription carries on */
      res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", signed( regauths[ "1000" ], "00000002" ) ), res )
      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( store.has( reg ) ).to.be.true
      expect( dialog.destroyed ).to.be.false
    } )

    it( "a challenge the registrar made to another user is not taken up by a NOTIFY that fails", async function() {
      const { regauths, registrar } = registrarauths()
      const { sub, handlers } = await subscribe( "biloxi.com", { userlookup, registrar } )
      const ourauth = sub._auth

      /* 2000's nonce and username, with the wrong password */
      let res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", credentials( regauths[ "2000" ], "00000001", "2000", "zanzibar" ) ), res )
      expect( res.sent ).to.have.lengthOf( 1 )
      expect( res.sent[ 0 ].code ).to.equal( 403 )
      expect( sub._auth ).to.equal( ourauth )

      /* 2000's nonce, with 1000's username and password */
      const before = noncestate( regauths[ "2000" ] )
      res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", credentials( regauths[ "2000" ], "00000002", "1000", "zanzibar" ) ), res )

      expectchallenged( res, sub )
      expect( sub._auth ).to.not.equal( regauths[ "2000" ] )
      expect( noncestate( regauths[ "2000" ] ) ).to.deep.equal( before )
      expect( sub._user ).to.be.undefined
    } )
  } )
} )
