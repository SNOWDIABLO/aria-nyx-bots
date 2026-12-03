// ─── Limites d'usage (texte / images) ────────────────────

const fs = require('fs');
const path = require('path');
const config = require('./config');
const logger = require('./logger');

// Chemins des fichiers de données persistantes
const DATA_DIR = path.join(__dirname, '..', 'data');
const SUBSCRIBERS_FILE = path.join(DATA_DIR, 'subscribers.json');
const USAGE_FILE = path.join(DATA_DIR, 'usage.json');

// Crée le dossier de données s'il n'existe pas
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Gère abonnés, admins et quotas quotidiens par utilisateur et globaux
class LimitsManager {
  // Initialise les états en mémoire puis charge les données du disque
  constructor() {
    this.subscribers = new Set();
    this.adminIds = new Set();
    this.usage = new Map(); // userId -> { date, count }
    this.imageUsage = new Map(); // userId -> { date, count }  -- séparé du texte
    this.globalUsage = { date: '', count: 0 };
    this.globalImageUsage = { date: '', count: 0 };
    this.loadData();
  }

  // ─── Persistence ──────────────────────────────────────────

  // Charge abonnés, admins et compteurs d'usage depuis les fichiers JSON
  loadData() {
    try {
      // Abonnés et admins sauvegardés
      if (fs.existsSync(SUBSCRIBERS_FILE)) {
        const data = JSON.parse(fs.readFileSync(SUBSCRIBERS_FILE, 'utf8'));
        this.subscribers = new Set(data.subscribers || []);
        this.adminIds = new Set(data.admins || []);
      }
      // Compteurs d'usage (texte, images, globaux)
      if (fs.existsSync(USAGE_FILE)) {
        const data = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
        for (const [k, v] of Object.entries(data.users || {})) {
          this.usage.set(k, v);
        }
        for (const [k, v] of Object.entries(data.imageUsers || {})) {
          this.imageUsage.set(k, v);
        }
        this.globalUsage = data.global || { date: '', count: 0 };
        this.globalImageUsage = data.globalImage || { date: '', count: 0 };
      }
      // Charger les admins depuis .env aussi
      const envAdmins = (process.env.ADMIN_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
      envAdmins.forEach(id => this.adminIds.add(id));
    } catch (e) {
      logger.error(`Erreur chargement limites: ${e.message}`);
    }
  }

  // Écrit la liste des abonnés et des admins sur le disque
  saveSubscribers() {
    try {
      fs.writeFileSync(SUBSCRIBERS_FILE, JSON.stringify({
        subscribers: [...this.subscribers],
        admins: [...this.adminIds],
      }, null, 2));
    } catch (e) {
      logger.error(`Erreur save subscribers: ${e.message}`);
    }
  }

  // Écrit les compteurs d'usage (texte, images, globaux) sur le disque
  saveUsage() {
    try {
      // Conversion des Map en objets sérialisables
      const users = {};
      for (const [k, v] of this.usage.entries()) users[k] = v;
      const imageUsers = {};
      for (const [k, v] of this.imageUsage.entries()) imageUsers[k] = v;
      fs.writeFileSync(USAGE_FILE, JSON.stringify({
        users,
        imageUsers,
        global: this.globalUsage,
        globalImage: this.globalImageUsage,
      }, null, 2));
    } catch (e) {
      logger.error(`Erreur save usage: ${e.message}`);
    }
  }

  // ─── Roles ────────────────────────────────────────────────

  // Indique si l'utilisateur est admin (whitelist ou permission Administrator)
  isAdmin(userId, memberOrPerms = null) {
    // Whitelist explicite via .env (ADMIN_USER_IDS)
    if (this.adminIds.has(String(userId))) return true;
    if (!memberOrPerms) return false;
    // Cas 1 : objet PermissionsBitField direct (interaction.memberPermissions)
    if (typeof memberOrPerms.has === 'function') {
      try { if (memberOrPerms.has('Administrator')) return true; } catch (_) {}
    }
    // Cas 2 : GuildMember avec .permissions
    if (memberOrPerms.permissions && typeof memberOrPerms.permissions.has === 'function') {
      try { if (memberOrPerms.permissions.has('Administrator')) return true; } catch (_) {}
    }
    // Cas 3 : APIInteractionGuildMember (string bitfield brut)
    if (memberOrPerms.permissions && typeof memberOrPerms.permissions === 'string') {
      try {
        const ADMIN_BIT = 0x8n; // 1 << 3
        if ((BigInt(memberOrPerms.permissions) & ADMIN_BIT) !== 0n) return true;
      } catch (_) {}
    }
    return false;
  }

  /**
   * Vérifie si un user est premium.
   * @param {string} userId - L'ID Discord
   * @param {GuildMember} member - L'objet member (pour vérifier les rôles MEE6 auto)
   */
  isPremium(userId, member = null) {
    // Whitelist manuelle (cadeaux, beta testeurs)
    if (this.subscribers.has(String(userId))) return true;
    // Auto via rôle Discord (abonnement MEE6)
    if (member && config.limits.premiumRoleIds.length > 0) {
      const memberRoleIds = member.roles?.cache?.map(r => r.id) || [];
      if (config.limits.premiumRoleIds.some(rid => memberRoleIds.includes(rid))) {
        return true;
      }
    }
    return false;
  }

  // ─── Check / Record ───────────────────────────────────────

  // Renvoie la date du jour (UTC) au format YYYY-MM-DD
  todayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  // Vérifie si l'utilisateur peut envoyer un message texte (quota global puis perso)
  canUse(userId, member = null) {
    const id = String(userId);
    const today = this.todayKey();

    // Admin = illimité (whitelist .env OU permission Administrator Discord)
    if (this.isAdmin(id, member)) {
      return { allowed: true, tier: 'admin', remaining: Infinity, limit: Infinity };
    }

    // Reset global si nouveau jour
    if (this.globalUsage.date !== today) {
      this.globalUsage = { date: today, count: 0 };
    }

    // Check global limit
    if (this.globalUsage.count >= config.limits.globalPerDay) {
      return { allowed: false, tier: 'global', remaining: 0, limit: config.limits.globalPerDay, reason: 'global' };
    }

    // Tier user (vérifie aussi le rôle Discord pour MEE6)
    const tier = this.isPremium(id, member) ? 'premium' : 'free';
    const limit = tier === 'premium' ? config.limits.premiumPerDay : config.limits.freePerDay;

    // Compteur perso, remis à zéro si nouveau jour
    let u = this.usage.get(id);
    if (!u || u.date !== today) {
      u = { date: today, count: 0 };
      this.usage.set(id, u);
    }

    if (u.count >= limit) {
      return { allowed: false, tier, remaining: 0, limit, reason: 'user' };
    }

    return { allowed: true, tier, remaining: limit - u.count, limit };
  }

  // Enregistre une utilisation texte (global + perso sauf admin) et sauvegarde
  recordUse(userId) {
    const id = String(userId);
    const today = this.todayKey();

    if (this.isAdmin(id)) {
      // On compte quand même pour le global
      if (this.globalUsage.date !== today) this.globalUsage = { date: today, count: 0 };
      this.globalUsage.count++;
      this.saveUsage();
      return;
    }

    // Compteur global
    if (this.globalUsage.date !== today) this.globalUsage = { date: today, count: 0 };
    this.globalUsage.count++;

    // Compteur de l'utilisateur
    let u = this.usage.get(id);
    if (!u || u.date !== today) {
      u = { date: today, count: 0 };
      this.usage.set(id, u);
    }
    u.count++;
    this.saveUsage();
  }

  // ─── Limite IMAGE ─────────────────────────────────────────

  // Vérifie si l'utilisateur peut générer une image (quota global puis perso)
  canUseImage(userId, member = null) {
    const id = String(userId);
    const today = this.todayKey();

    // Admin = illimité (whitelist .env OU permission Administrator Discord)
    if (this.isAdmin(id, member)) {
      return { allowed: true, tier: 'admin', remaining: Infinity, limit: Infinity };
    }

    // Reset global si nouveau jour
    if (this.globalImageUsage.date !== today) {
      this.globalImageUsage = { date: today, count: 0 };
    }

    // Limite globale d'images
    if (this.globalImageUsage.count >= config.limits.globalImagesPerDay) {
      return { allowed: false, tier: 'global', remaining: 0, limit: config.limits.globalImagesPerDay, reason: 'global' };
    }

    // Tier et limite de l'utilisateur
    const tier = this.isPremium(id, member) ? 'premium' : 'free';
    const limit = tier === 'premium' ? config.limits.premiumImagesPerDay : config.limits.freeImagesPerDay;

    // Compteur perso, remis à zéro si nouveau jour
    let u = this.imageUsage.get(id);
    if (!u || u.date !== today) {
      u = { date: today, count: 0 };
      this.imageUsage.set(id, u);
    }

    if (u.count >= limit) {
      return { allowed: false, tier, remaining: 0, limit, reason: 'user' };
    }

    return { allowed: true, tier, remaining: limit - u.count, limit };
  }

  // Enregistre une génération d'image (global + perso sauf admin) et sauvegarde
  recordImageUse(userId) {
    const id = String(userId);
    const today = this.todayKey();

    // Compteur global (admins inclus)
    if (this.globalImageUsage.date !== today) this.globalImageUsage = { date: today, count: 0 };
    this.globalImageUsage.count++;

    // Compteur perso (les admins ne sont pas comptés)
    if (!this.isAdmin(id)) {
      let u = this.imageUsage.get(id);
      if (!u || u.date !== today) {
        u = { date: today, count: 0 };
        this.imageUsage.set(id, u);
      }
      u.count++;
    }
    this.saveUsage();
  }

  // Construit le message affiché quand la limite d'images est atteinte
  buildImageLimitMessage(check) {
    const url = config.limits.subscribeUrl;
    if (check.reason === 'global') {
      return `🚫 Limite globale d'images atteinte (${check.limit}/jour). Réessaie demain.`;
    }
    if (check.tier === 'free') {
      return `🎨 Tu as utilisé tes **${check.limit} images gratuites du jour**.\n\n💎 Abonne-toi à 10$/mois pour passer à **${config.limits.premiumImagesPerDay} images/jour** : ${url}`;
    }
    if (check.tier === 'premium') {
      return `🎨 Tu as utilisé tes **${check.limit} images premium du jour**. Reset à minuit. Merci pour ton soutien 💎`;
    }
    return `🎨 Limite atteinte. Réessaie plus tard.`;
  }

  // ─── Premium management ───────────────────────────────────

  // Ajoute un abonné et sauvegarde
  addSubscriber(userId) {
    this.subscribers.add(String(userId));
    this.saveSubscribers();
  }

  // Retire un abonné, sauvegarde et indique s'il existait
  removeSubscriber(userId) {
    const removed = this.subscribers.delete(String(userId));
    this.saveSubscribers();
    return removed;
  }

  // Renvoie la liste des IDs abonnés
  listSubscribers() {
    return [...this.subscribers];
  }

  // Ajoute un admin et sauvegarde
  addAdmin(userId) {
    this.adminIds.add(String(userId));
    this.saveSubscribers();
  }

  // ─── Stats ────────────────────────────────────────────────

  // Renvoie les statistiques du jour (usage global, abonnés, admins, actifs)
  getStats() {
    const today = this.todayKey();
    const totalToday = (this.globalUsage.date === today) ? this.globalUsage.count : 0;
    return {
      todayTotal: totalToday,
      globalLimit: config.limits.globalPerDay,
      subscribers: this.subscribers.size,
      admins: this.adminIds.size,
      activeUsers: [...this.usage.values()].filter(u => u.date === today).length,
    };
  }

  // Construit le message affiché quand la limite de messages est atteinte
  buildLimitMessage(check) {
    const url = config.limits.subscribeUrl;
    if (check.reason === 'global') {
      return `🚫 Limite quotidienne globale atteinte (${check.limit} messages/jour). Réessaie demain ou abonne-toi pour soutenir : ${url}`;
    }
    if (check.tier === 'free') {
      return `⏸️ Tu as utilisé tes **${check.limit} messages gratuits du jour**. Reset à minuit (UTC).\n\n💎 Abonne-toi pour passer à **${config.limits.premiumPerDay} messages/jour** : ${url}`;
    }
    if (check.tier === 'premium') {
      return `⏸️ Tu as utilisé tes **${check.limit} messages premium du jour**. Reset à minuit (UTC). Merci pour ton soutien ! 💎`;
    }
    return `⏸️ Limite atteinte. Réessaie plus tard.`;
  }
}

// Instance unique partagée (singleton)
const limits = new LimitsManager();
module.exports = limits;