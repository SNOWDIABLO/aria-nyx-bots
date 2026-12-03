/**
 * Boîte de messages que les users peuvent laisser pour SnowDiablo via les bots.
 * SnowDiablo les consulte avec /inbox.
 */
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

// --- Chemins et initialisation ---
const DATA_DIR = path.join(__dirname, '..', 'data');
const INBOX_FILE = path.join(DATA_DIR, 'inbox.json');

// Crée le dossier de données s'il n'existe pas
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// --- Classe Inbox ---
class Inbox {
  // Initialise la liste des messages et la charge depuis le disque
  constructor() {
    this.messages = []; // { id, from, fromId, text, ts, channel, read }
    this.load();
  }

  // Charge les messages depuis le fichier JSON (ignore les erreurs)
  load() {
    try {
      if (fs.existsSync(INBOX_FILE)) {
        const data = JSON.parse(fs.readFileSync(INBOX_FILE, 'utf8'));
        this.messages = data.messages || [];
      }
    } catch (e) {
      logger.error(`Erreur load inbox: ${e.message}`);
    }
  }

  // Sauvegarde les messages dans le fichier JSON
  save() {
    try {
      fs.writeFileSync(INBOX_FILE, JSON.stringify({ messages: this.messages }, null, 2));
    } catch (e) {
      logger.error(`Erreur save inbox: ${e.message}`);
    }
  }

  // Ajoute un nouveau message (texte limité à 1000 car., 200 messages max) et le sauvegarde
  add(fromId, fromName, text, channelName = null) {
    // Génère un identifiant unique à partir de l'heure et d'un aléa
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const msg = {
      id,
      fromId: String(fromId),
      from: fromName,
      text: (text || '').slice(0, 1000),
      ts: Date.now(),
      channel: channelName,
      read: false,
    };
    this.messages.push(msg);
    // Supprime le plus ancien message si la limite est dépassée
    if (this.messages.length > 200) this.messages.shift();
    this.save();
    return msg;
  }

  // Retourne les messages du plus récent au plus ancien (filtre non lus et limite optionnels)
  list({ unreadOnly = false, limit = 20 } = {}) {
    let list = this.messages.slice().reverse();
    if (unreadOnly) list = list.filter((m) => !m.read);
    return list.slice(0, limit);
  }

  // Marque tous les messages comme lus et sauvegarde
  markAllRead() {
    this.messages.forEach((m) => (m.read = true));
    this.save();
  }

  // Retourne le nombre de messages non lus
  unreadCount() {
    return this.messages.filter((m) => !m.read).length;
  }

  // Formate un message pour l'affichage (auteur, date, salon et texte)
  format(msg) {
    const date = new Date(msg.ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const channel = msg.channel ? ` (#${msg.channel})` : '';
    return `📩 **${msg.from}** • ${date}${channel}\n> ${msg.text}`;
  }
}

// --- Export (instance unique) ---
const inbox = new Inbox();
module.exports = inbox;