

const sipauth = require( "@babblevoice/babble-drachtio-auth" )

const uacstore = require( "./uacstore.js" )
const doc = require( "./presencedocument.js" )

const expiresmatch = /expires=(\d*)/
const activematch = /^(active|init)/
const terminatedmatch = /^terminated/

class subscription {
  /**
   * @param { object } reg - the register object from babble-drachtio-registrar
   * @param { object } options - options
   * @param { object } options - our options object
   * @param { function } options.userlookup - async user lookup function - required
   * @param { boolean } [ options.proxy = true ] - true = respond with 407 otherwise 401
   * @param { number } [ options.authtimeout = 100000 ] - timeout in mS
  */
  constructor( reg, options ) {

    this.reg = reg
    this.uuid = reg.uuid
    this._options = options

    try {
      this._createdialog()
    } catch( e ) {
      console.error( `Error with creating client subscription for ${reg.auth.username}@${reg.auth.realm}` )
      console.error( e )
    }
  }

  /**
   * @private
   */
  async _createdialog() {

    try {
      this.dialog = await this._options.srf.createUAC( this.reg.contacts[ 0 ], {
        "method": "SUBSCRIBE",
        "headers": {
          "To": `<sip:${this.reg.auth.username}@${this.reg.auth.realm}>`,
          "From": `<sip:${this.reg.auth.username}@${this.reg.auth.realm}>`,
          "Event": "presence",
          "Expires": this.reg.expiresin,
          "Accept": "application/pidf+xml"
        }
      } )
    } catch( e ) {
      console.error( "Failed SUBSCRIBE to client." )
      return
    }

    this._auth = sipauth.create( this._options.proxy )
    uacstore.set( this )

    this.dialog.on( "destroy", this._ondestroy.bind( this ) )
    this.dialog.on( "notify", this._onnotify.bind( this ) )
  }

  /**
   * 
   * @param { object } reg 
   * @param { object } options 
   * @returns 
   */
  static create( reg, options ) {
    if( uacstore.has( reg ) ) return
    return new subscription( reg, options )
  }

  /**
   * 
   * @param { object } reg 
   */
  static destroy( reg ) {
    uacstore.delete( reg )
  }

  /**
   * @private
   */
  async _ondestroy() {
    uacstore.delete( this )
  }

  /**
   * Challenge a NOTIFY from the phone. If auth could not challenge it (no
   * realm in the From header, say), no answer will come: make sure the phone
   * has a final response (auth 1.3.2 sends 403 itself, earlier versions send
   * nothing) and end this subscription rather than keep one we cannot
   * authenticate.
   * @param { object } req
   * @param { object } res
   * @returns { boolean } - whether it challenged
   */
  #challenge( req, res ) {
    if( this._auth.requestauth( req, res ) ) return true

    if( !res.finalResponseSent ) res.send( 403, "Unknown domain" )
    this.#end()
    return false
  }

  /**
   * End this subscription: take it out of the store and end its dialog.
   * drachtio-srf emits no destroy for a dialog we end ourselves, so
   * _ondestroy() will not take it out for us.
   */
  #end() {
    uacstore.delete( this )
    this.dialog.destroy( ( err ) => {
      if( err ) console.error( "Failed to end SUBSCRIBE dialog", err )
    } )
  }

  /**
   * Challenge with a new nonce, as uassubscription does. A phone may count nc
   * from 1 again for a challenge, and the nonce it has been using would refuse
   * that as a replay. The auth we had may also be the registrar's, which a
   * challenge would change.
   * @param { object } req
   * @param { object } res
   * @returns { boolean } - whether it challenged
   */
  #challengeanew( req, res ) {
    this._auth = sipauth.create( this._options.proxy )
    return this.#challenge( req, res )
  }

  /**
   * A NOTIFY from the phone. Whatever goes wrong while we handle it (the user
   * lookup failing, say), the phone gets a final response: without one it
   * retransmits until it times out, and may end the subscription.
   * @private
   * @param { object } req
   * @param { object } res
   */
  async _onnotify( req, res ) {
    try {
      await this.#handlenotify( req, res )
    } catch( e ) {
      console.error( "Failed to handle NOTIFY from client", e )
      if( !res.finalResponseSent ) res.send( 500 )
    }
  }

  /**
   * @param { object } req
   * @param { object } res
   */
  // eslint-disable-next-line complexity
  async #handlenotify( req, res ) {

    /*
      The phone has ended the subscription, and RFC 6665 (4.1.3) expects 200.
      Do not challenge it: drachtio-srf ends the dialog after this NOTIFY
      whatever we answer, so the NOTIFY answering a challenge would find no
      dialog. Nor read its body, which no one has authenticated: there is no
      subscription left for it to update.
    */
    const substate = req.get( "Subscription-State" )
    if( substate && terminatedmatch.test( substate ) ) {
      uacstore.delete( this )
      res.send( 200 )
      return
    }

    if( !this._auth.has( req ) ) {
      this.#challengeanew( req, res )
      return
    }

    const authorization = this._auth.parseauthheaders( req )

    /* username or realm cannot change in the same subscription: refused
      before they are checked, so one user's credentials are never checked
      with another's password, or against the registrar's challenge to
      another (which checking moves on) */
    if( this._user && ( this._user.username != authorization.username ||
          this._user.realm != authorization.realm ) ) {
      res.send( 403, "Inconsistent" )
      return
    }

    /* the user is kept once their credentials pass, not before: wrong ones
      must not decide whose credentials the NOTIFYs after them need */
    let user = this._user
    if( !user ) {
      user = await this._options.userlookup( authorization.username, authorization.realm )
      if( !user ) {
        /* as for a wrong password: the phone is not told which it was */
        console.error( `NOTIFY from ${req.source_address}:${req.source_port} refused: ` +
          `no user ${authorization.username}@${authorization.realm}` )
        res.send( 403, "Forbidden" )
        this.#end()
        return
      }
    }

    /* Our current challenge, or one the registrar made: the registrar finds
      that by the username the credentials give, so it is to the user whose
      password we check them with. Ours from before a stale nonce was
      replaced (a NOTIFY already on its way) is one it does not know, and is
      challenged. */
    let auth = this._auth
    if( !auth.equal( authorization ) ) {
      auth = this._options.registrar && this._options.registrar.getauth( req )
      if( !auth ) {
        this.#challengeanew( req, res )
        return
      }
    }

    if( !auth.verifyauth( req, authorization, user.secret ) ) {
      if( auth.stale ) {
        /* the registrar's challenge is taken up only once credentials for it
          pass: until then the phone answers a challenge of ours */
        if( auth === this._auth ) this.#challenge( req, res )
        else this.#challengeanew( req, res )
        return
      }
      /* as for a user we cannot find: the phone is not told which it was */
      console.error( `NOTIFY from ${req.source_address}:${req.source_port} refused: ` +
        `wrong credentials for ${authorization.username}@${authorization.realm}` )
      res.send( 403, "Forbidden" )
      return
    }

    this._auth = auth
    if( !this._user ) {
      this._user = user
      this._user.username = authorization.username
      this._user.realm = authorization.realm
      this._user.entity = authorization.username + "@" + authorization.realm
    }

    /*
      Should be active and possibly contain ;expires= where 0 expires the subscription.
    */
    if( !substate || null === substate.match( activematch ) ) {
      res.send( 400, "Wrong subscription state" )
      return
    }

    const expires = substate.match( expiresmatch )
    if( null !== expires && 1 < expires.length ) {
      if( "0" == expires[ 1 ] ) {
        uacstore.delete( this )
        res.send( 200 )
        return
      }
    }

    if( 0 === parseInt( req.get( "Content-Length" ) ) ) {
      res.send( 200 )
      return
    }

    /* We are now authed */
    const s = doc.parsepidfxml( req.get( "Content-Type" ), req.body )
    if( false === s ) {
      res.send( 400, "Bad request - or at least we don't understand it" )
      return
    }

    /* answer first: a listener that throws must not cost the phone its 200 */
    res.send( 200 )
    this._options.em.emit( "presence.status.in", {
      ...s,
      ...{
        "entity": this._user.entity,
        "source": {
          "event": "NOTIFY",
          "address": req.source_address,
          "port": req.source_port,
          "related": this.reg.contacts[ 0 ]
        }
      }
    } )
  }
}

module.exports = subscription
