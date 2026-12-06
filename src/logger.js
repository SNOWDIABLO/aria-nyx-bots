// --- Dépendances ---
const winston = require('winston');
const path = require('path');

// --- Configuration du logger ---
// Crée le logger : niveau configurable via LOG_LEVEL, format horodaté, sorties console et fichiers
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  // Format commun : horodatage puis ligne "[date] NIVEAU: message"
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    // Met en forme chaque ligne de log (niveau en majuscules)
    winston.format.printf(({ timestamp, level, message }) => {
      return `[${timestamp}] ${level.toUpperCase()}: ${message}`;
    })
  ),
  transports: [
    // Console : sortie colorisée pour la lisibilité
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        // Met en forme la ligne console (le niveau garde ses codes couleur)
        winston.format.printf(({ timestamp, level, message }) => {
          return `[${timestamp}] ${level}: ${message}`;
        })
      ),
    }),
    // Fichier dédié aux erreurs uniquement
    new winston.transports.File({
      filename: path.join(__dirname, '../logs/error.log'),
      level: 'error',
    }),
    // Fichier regroupant tous les logs
    new winston.transports.File({
      filename: path.join(__dirname, '../logs/combined.log'),
    }),
  ],
});

// --- Export ---
module.exports = logger;