
const events = require( "events" )
const expect = require( "chai" ).expect
const sipauth = require( "@babblevoice/babble-drachtio-auth" )
const Presence = require( "../../index.js" )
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
   * With no content, an empty NOTIFY that keeps the subscription.
   * @param { string } from - the From URI
   * @param { string } [ authorization ] - a Proxy-Authorization header
   * @param { object } [ content ]
   * @param { string } [ content.type ] - Content-Type
   * @param { string } [ content.body ]
   * @param { string | null } [ content.substate ] - Subscription-State, null for none
   */
  function notify( from, authorization, { type, body = "", substate = "active;expires=3600" } = {} ) {
    return {
      msg: { uri: "sip:1000@10.0.0.6:5060", method: "NOTIFY" },
      body,
      source_address: "10.0.0.6",
      source_port: 5060,
      getParsedHeader: ( hdr ) => {
        if( "from" === hdr.toLowerCase() ) return { uri: from }
      },
      get: ( hdr ) => {
        switch( hdr.toLowerCase() ) {
        case "proxy-authorization": return authorization
        case "subscription-state": return substate ?? undefined
        case "content-type": return type
        case "content-length": return String( Buffer.byteLength( body ) )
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
   * The SUBSCRIBE dialog we make with a phone, and the handlers we hang off it.
   */
  function newdialog() {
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
    return { dialog, handlers }
  }

  /**
   * A registration from 1000, as the registrar has it.
   * @param { string } realm
   */
  function newreg( realm ) {
    return {
      uuid: "6b8f5c5e-sip305",
      contacts: [ "sip:1000@10.0.0.6:5060" ],
      auth: { username: "1000", realm },
      expiresin: 3600
    }
  }

  /**
   * @param { string } realm
   * @param { object } [ options ] - added to the subscription's options
   */
  async function subscribe( realm, options = {} ) {
    const { dialog, handlers } = newdialog()
    const reg = newreg( realm )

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
        expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Forbidden" } ] )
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
      expect( failures.logged ).to.deep.equal( [
        [ "NOTIFY from 10.0.0.6:5060 refused: no user 1000@biloxi.com" ],
        [ "Failed to end SUBSCRIBE dialog", dialog.failure ]
      ] )
    } )
  } )

  /* The phone retransmits a NOTIFY until it has a final response, and may end
    the subscription if none comes: every NOTIFY gets exactly one. */

  const pidf = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>" +
    "<presence xmlns=\"urn:ietf:params:xml:ns:pidf\" entity=\"sip:1000@biloxi.com\">" +
    "<tuple id=\"t1\"><status><basic>open</basic></status><note>Online</note></tuple>" +
    "</presence>"

  /**
   * Collect the presence.status.in events em sends.
   * @param { object } em
   */
  function statusin( em ) {
    const got = []
    em.on( "presence.status.in", ( s ) => got.push( s ) )
    return got
  }

  /**
   * Send the subscription's first NOTIFY, which we challenge, then one that
   * answers the challenge.
   * @param { object } sub
   * @param { object } handlers
   * @param { object } [ content ] - for the answer, as notify() takes it
   * @returns { Promise< object > } - the res the answer was sent
   */
  async function challengeandanswer( sub, handlers, content ) {
    let res = newres()
    await handlers.notify( notify( "sip:1000@biloxi.com" ), res )
    expectchallenged( res, sub )

    res = newres()
    await handlers.notify( notify( "sip:1000@biloxi.com", signed( sub._auth, "00000001" ), content ), res )
    return res
  }

  describe( "a NOTIFY that passes auth (SIP-323)", function() {

    it( "with a body gets 200, and its presence goes out", async function() {
      const em = new events.EventEmitter()
      const got = statusin( em )
      const { sub, handlers } = await subscribe( "biloxi.com", { em } )

      const res = await challengeandanswer( sub, handlers, { type: "application/pidf+xml", body: pidf } )

      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( got ).to.deep.equal( [ {
        "status": "open",
        "note": "Online",
        "dnd": false,
        "onthephone": false,
        "entity": "1000@biloxi.com",
        "source": {
          "event": "NOTIFY",
          "address": "10.0.0.6",
          "port": 5060,
          "related": "sip:1000@10.0.0.6:5060"
        }
      } ] )
    } )

    it( "with a body we cannot read gets 400, and no presence goes out", async function() {
      const em = new events.EventEmitter()
      const got = statusin( em )
      const { sub, handlers } = await subscribe( "biloxi.com", { em } )

      /* XML, but with no tuple to read a status from */
      const unreadable = pidf.replace( /<tuple .*<\/tuple>/, "" )
      expect( unreadable ).to.not.include( "tuple" )

      const failures = watchfailures()
      let res
      try {
        res = await challengeandanswer( sub, handlers, { type: "application/pidf+xml", body: unreadable } )
      } finally {
        await failures.stop()
      }

      expect( res.sent ).to.deep.equal( [ { code: 400, msg: "Bad request - or at least we don't understand it" } ] )
      expect( got ).to.be.empty
      expect( failures.unhandled ).to.be.empty
      expect( failures.logged ).to.have.lengthOf( 1 )
      expect( failures.logged[ 0 ][ 0 ] ).to.equal( "Cannot read presence document" )
    } )

    it( "with a body that has no note gets 200, and its presence goes out with an empty note", async function() {
      const em = new events.EventEmitter()
      const got = statusin( em )
      const { sub, handlers } = await subscribe( "biloxi.com", { em } )

      /* a note is optional (RFC 3863) */
      const nonote = pidf.replace( "<note>Online</note>", "" )

      const res = await challengeandanswer( sub, handlers, { type: "application/pidf+xml", body: nonote } )

      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( got ).to.have.lengthOf( 1 )
      expect( got[ 0 ] ).to.include( { "status": "open", "note": "", "dnd": false, "onthephone": false } )
    } )

    it( "with no Subscription-State gets 400", async function() {
      const { sub, handlers } = await subscribe( "biloxi.com" )

      const res = await challengeandanswer( sub, handlers, { substate: null } )

      expect( res.sent ).to.deep.equal( [ { code: 400, msg: "Wrong subscription state" } ] )
    } )

    it( "keeps its 200 when a presence listener throws", async function() {
      const em = new events.EventEmitter()
      const failure = new Error( "a listener failed" )
      em.on( "presence.status.in", () => { throw failure } )
      const { sub, handlers } = await subscribe( "biloxi.com", { em } )

      const failures = watchfailures()
      let res
      try {
        res = await challengeandanswer( sub, handlers, { type: "application/pidf+xml", body: pidf } )
      } finally {
        await failures.stop()
      }

      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( failures.unhandled ).to.be.empty
      expect( failures.logged ).to.deep.equal( [ [ "Failed to handle NOTIFY from client", failure ] ] )
    } )

    it( "gets 500 when the user lookup fails, and the subscription is kept", async function() {
      const failure = new Error( "lookup failed" )
      const { sub, reg, dialog, handlers } = await subscribe( "biloxi.com", {
        userlookup: async () => { throw failure }
      } )

      const failures = watchfailures()
      let res
      try {
        res = await challengeandanswer( sub, handlers )
      } finally {
        await failures.stop()
      }

      expect( res.sent ).to.deep.equal( [ { code: 500, msg: undefined } ] )
      expect( failures.unhandled ).to.be.empty
      expect( failures.logged ).to.deep.equal( [ [ "Failed to handle NOTIFY from client", failure ] ] )
      expect( store.has( reg ) ).to.be.true
      expect( dialog.destroyed ).to.be.false
    } )
  } )

  describe( "a NOTIFY from a user we cannot find (SIP-323)", function() {

    it( "gets 403, and the subscription leaves the store and its dialog ends", async function() {
      const { sub, reg, dialog, handlers } = await subscribe( "biloxi.com", { userlookup: async () => undefined } )

      const res = await challengeandanswer( sub, handlers )

      expect( res.sent ).to.deep.equal( [ { code: 403, msg: "Forbidden" } ] )
      expect( store.has( reg ) ).to.be.false
      expect( dialog.destroyed ).to.be.true
    } )
  } )

  describe( "a NOTIFY refused for its credentials (SIP-343)", function() {

    /* A user we cannot find and a wrong password get the same 403, as they
      do in uassubscription, so a phone cannot learn from it which users
      exist. The log says which. */

    /**
     * The subscription's first NOTIFY, challenged, then answered with
     * credentials.
     * @param { function } credentials - the Proxy-Authorization header, from the auth that challenged
     * @param { object } [ options ] - added to the subscription's options
     * @returns { Promise< object > } - the res the answer was sent, and what was logged
     */
    async function refused( credentials, options ) {
      const { sub, handlers } = await subscribe( "biloxi.com", options )

      let res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com" ), res )
      expectchallenged( res, sub )

      res = newres()
      const failures = watchfailures()
      try {
        await handlers.notify( notify( "sip:1000@biloxi.com", credentials( sub._auth ) ), res )
      } finally {
        await failures.stop()
      }

      expect( failures.unhandled ).to.be.empty
      return { res, logged: failures.logged }
    }

    it( "a user we cannot find and a wrong password get the same 403, and the log tells them apart", async function() {
      const nouser = await refused( ( auth ) => signed( auth, "00000001" ), { userlookup: async () => undefined } )
      const wrongpassword = await refused( ( auth ) => signed( auth, "00000001" ).replace( /response="\w+"/, "response=\"00\"" ) )

      expect( nouser.res.sent ).to.deep.equal( [ { code: 403, msg: "Forbidden" } ] )
      expect( wrongpassword.res.sent ).to.deep.equal( nouser.res.sent )
      expect( nouser.logged ).to.deep.equal( [ [ "NOTIFY from 10.0.0.6:5060 refused: no user 1000@biloxi.com" ] ] )
      expect( wrongpassword.logged ).to.deep.equal( [
        [ "NOTIFY from 10.0.0.6:5060 refused: wrong credentials for 1000@biloxi.com" ]
      ] )
    } )
  } )

  describe( "a NOTIFY that ends the subscription (SIP-323)", function() {

    /* drachtio-srf ends the dialog after it whatever we answer: a challenge
      would be answered by a NOTIFY that finds no dialog */

    it( "gets 200 without a challenge, the subscription leaves the store, and its body is not read", async function() {
      const em = new events.EventEmitter()
      const got = statusin( em )
      const { reg, dialog, handlers } = await subscribe( "biloxi.com", { em } )

      const res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", undefined, {
        type: "application/pidf+xml",
        body: pidf,
        substate: "terminated;reason=noresource"
      } ), res )

      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( store.has( reg ) ).to.be.false
      expect( got ).to.be.empty
      /* the phone ended it: nothing for us to send */
      expect( dialog.destroyed ).to.be.false
    } )

    it( "gets 200 once the subscription has been running", async function() {
      const { sub, reg, handlers } = await subscribe( "biloxi.com", { em: new events.EventEmitter() } )
      expect( ( await challengeandanswer( sub, handlers ) ).sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )

      const res = newres()
      await handlers.notify( notify( "sip:1000@biloxi.com", undefined, { substate: "terminated;reason=timeout" } ), res )

      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( store.has( reg ) ).to.be.false
    } )
  } )

  describe( "with subscribeonregister on (SIP-323)", function() {

    it( "a phone that registers is subscribed to, and its NOTIFY runs from challenge to 200", async function() {
      const { dialog, handlers } = newdialog()
      const subscribes = []
      const em = new events.EventEmitter()
      const got = statusin( em )

      new Presence( {
        srf: {
          use: () => {},
          createUAC: async ( uri, opts ) => {
            subscribes.push( { uri, opts } )
            return dialog
          }
        },
        em,
        proxy: true,
        subscribeonregister: true,
        userlookup: async ( username, realm ) => ( { username, realm, secret: "zanzibar" } )
      } )

      /* as the registrar sends it */
      const reg = { ...newreg( "biloxi.com" ), allow: [ "INVITE", "SUBSCRIBE", "NOTIFY" ], initial: true }
      em.emit( "register", reg )

      /* the dialog is made asynchronously */
      await new Promise( ( resolve ) => setImmediate( resolve ) )

      expect( subscribes ).to.have.lengthOf( 1 )
      expect( subscribes[ 0 ].uri ).to.equal( "sip:1000@10.0.0.6:5060" )
      expect( subscribes[ 0 ].opts.method ).to.equal( "SUBSCRIBE" )
      const sub = store.get( reg )
      expect( sub ).to.be.an.instanceOf( subscription )

      const res = await challengeandanswer( sub, handlers, { type: "application/pidf+xml", body: pidf } )

      expect( res.sent ).to.deep.equal( [ { code: 200, msg: undefined } ] )
      expect( got ).to.have.lengthOf( 1 )
      expect( got[ 0 ].entity ).to.equal( "1000@biloxi.com" )
      expect( got[ 0 ].status ).to.equal( "open" )
      expect( store.has( reg ) ).to.be.true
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
