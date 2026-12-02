import { EventEmitter } from 'node:events';
import { loadSecrets, updateSecrets } from '../secureStore.js';

const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';

// Rafraîchit avant expiration plutôt que d'attendre l'échec d'un appel API
// (voir decision-app-twitch-enregistree-compte-perso-separe : le token
// d'accès expire en ~4h10, le refresh doit être automatique).
const REFRESH_MARGIN_SECONDS = 300;

const fatal = (message) => Object.assign(new Error(message), { fatalAuth: true });

export class TokenManager extends EventEmitter {
  constructor({ clientId, clientSecret }) {
    super();
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.accessToken = null;
    this.refreshToken = null;
    this._timer = null;
  }

  get hasTokens() {
    return Boolean(this.accessToken && this.refreshToken);
  }

  // Appelé au démarrage (jetons du magasin chiffré) et à la fin de la
  // connexion Twitch de l'assistant.
  setTokens({ accessToken, refreshToken }) {
    this.accessToken = accessToken;
    this.refreshToken = refreshToken;
    if (accessToken) this._stopped = false; // nouveaux jetons (reconnexion) : les refresh peuvent reprendre
  }

  async start() {
    if (!this.hasTokens) throw new Error('aucun jeton Twitch (connexion à faire dans l’assistant)');
    this._stopped = false; // un start() explicite après stop() relance les refresh
    try {
      const res = await fetch(VALIDATE_URL, {
        headers: { Authorization: `OAuth ${this.accessToken}` },
      });
      if (!res.ok) {
        await this.refresh();
        return;
      }
      const { expires_in, client_id } = await res.json();
      // Jeton émis pour une autre app Twitch (ex. l'ancienne, supprimée) : il ne
      // pourra jamais être rafraîchi avec ce Client ID — reconnexion nécessaire.
      if (client_id && client_id !== this.clientId) throw fatal('jeton émis pour une autre application Twitch');
      this._scheduleRefresh(expires_in);
    } catch (err) {
      if (err.fatalAuth) throw err;
      console.error('[twitch] validation du token échouée, tentative de refresh:', err.message);
      await this.refresh();
    }
  }

  // Un seul renouvellement à la fois : le refresh token est à usage unique, deux appels
  // simultanés en invalideraient un.
  refresh() {
    this._refreshing ??= this._refresh().finally(() => { this._refreshing = null; });
    return this._refreshing;
  }

  async _refresh() {
    try {
      return await this._refreshOnce();
    } catch (err) {
      if (!err.fatalAuth) throw err;
      // Refus : une autre instance du service a peut-être déjà renouvelé le jeton et enregistré
      // le nouveau sur le disque. On réessaie avec celui-là avant d'abandonner la connexion.
      const saved = (await loadSecrets()).twitchRefreshToken;
      if (!saved || saved === this.refreshToken) throw err;
      console.log('[twitch] jeton local périmé : nouvel essai avec celui du magasin');
      this.accessToken = (await loadSecrets()).twitchAccessToken || this.accessToken;
      this.refreshToken = saved;
      return await this._refreshOnce();
    }
  }

  async _refreshOnce() {
    const params = {
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
      client_id: this.clientId,
    };
    // Client public (flux Device Code) : pas de secret. Présent seulement pour
    // une ancienne app « confidentielle ».
    if (this.clientSecret) params.client_secret = this.clientSecret;
    const res = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams(params) });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Refresh du token Twitch échoué (${res.status}): ${text}`);
      // 400/401 = jeton ou app rejetés (pas une panne réseau) : inutile de réessayer.
      if (res.status === 400 || res.status === 401) err.fatalAuth = true;
      throw err;
    }
    const data = await res.json();
    this.accessToken = data.access_token;
    this.refreshToken = data.refresh_token;
    await this.persist();
    this._scheduleRefresh(data.expires_in);
    console.log('[twitch] token rafraîchi, prochaine expiration dans', data.expires_in, 's');
    this.emit('refreshed', this.accessToken);
    return this.accessToken;
  }

  retryMs = 60_000;

  _scheduleRefresh(expiresInSeconds) {
    this._arm(Math.max((expiresInSeconds - REFRESH_MARGIN_SECONDS) * 1000, 10_000));
  }

  _arm(delayMs) {
    if (this._timer) clearTimeout(this._timer);
    if (this._stopped) return; // arrêt demandé : un refresh en vol qui échoue ne doit pas se réarmer
    this._timer = setTimeout(() => {
      this.refresh().catch((err) => {
        console.error('[twitch] refresh automatique échoué:', err.message);
        // Panne passagère (réseau coupé à cet instant) : sans nouvel essai, le jeton mourait
        // et le chat restait coupé. Un refus définitif (fatalAuth) est inutile à réessayer.
        if (!err.fatalAuth) this._arm(this.retryMs);
      });
    }, delayMs);
    this._timer.unref();
  }

  // Le refresh token change à chaque rafraîchissement : le perdre = devoir
  // se reconnecter, d'où l'écriture immédiate dans le magasin chiffré.
  async persist() {
    try {
      await updateSecrets({ twitchAccessToken: this.accessToken, twitchRefreshToken: this.refreshToken });
    } catch (err) {
      console.error('[twitch] échec de la persistance des jetons:', err.message);
    }
  }

  stop() {
    this._stopped = true;
    if (this._timer) clearTimeout(this._timer);
  }
}
