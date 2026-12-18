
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
        if( "proxy-authorization" === hdr.toLowerCase() ) return authorization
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

      it( "are challenged with our nonce and the subscription kept", async function() {
        const { sub, reg, dialog, handlers } = await subscribe( "biloxi.com" )

        const res = newres()
        await handlers.notify( notify( "sip:1000@biloxi.com", authorization ), res )

        expect( res.sent ).to.have.lengthOf( 1 )
        expect( res.sent[ 0 ].code ).to.equal( 407 )
        expect( store.has( reg ) ).to.be.true
        expect( dialog.destroyed ).to.be.false
        expect( sub._auth._nonce ).to.not.equal( "0ld0ld" )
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

        expect( sub._auth ).to.equal( regauth )
        expect( regauth.checked ).to.equal( 1 )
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
} )
