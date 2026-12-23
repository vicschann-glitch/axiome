const crypto = require('crypto');
const { CHAPITRE, PACKS } = require('./catalogue.js');

const VENDEURS = {
  VS: { nom: 'Victor SCHANN', siret: '106 900 129 00011', cle: () => process.env.STRIPE_CLE_VICTOR },
};
const estTest = (v) => /^(sk|rk)_test_/.test(VENDEURS[v].cle() || '');
const actifs = () => Object.keys(VENDEURS).filter((v) => VENDEURS[v].cle());

// Seules les adresses du site et ses versions d'essai Vercel sont acceptées.
function racine(req) {
  const h = String(req.headers.host || '');
  if (/^[a-z0-9-]+\.vercel\.app$/.test(h)) return 'https://' + h;
  return 'https://www.axiome-cours.fr';
}

async function stripe(v, methode, chemin, champs) {
  const corps = champs ? new URLSearchParams(champs).toString() : undefined;
  const base = process.env.STRIPE_ADRESSE_TEST || 'https://api.stripe.com';
  const r = await fetch(base + '/v1/' + chemin, {
    method: methode,
    headers: {
      Authorization: 'Bearer ' + VENDEURS[v].cle(),
      'Stripe-Version': '2026-12-16.endive',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: corps,
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json();
  if (!r.ok) {
    const e = new Error((j.error && j.error.message) || 'Erreur Stripe');
    e.statut = r.status;
    throw e;
  }
  return j;
}

// « 1M-PACK TP-5 » devient la liste des lignes à payer, avec les prix du serveur.
function lignes(codes) {
  const vus = new Set();
  const res = [];
  for (const c of codes) {
    const m = /^(1M|1P|TM|TP|BM|BP)-(PACK|[1-9]\d?)$/.exec(c);
    if (!m || vus.has(c)) return null;
    vus.add(c);
    const p = PACKS[m[1]];
    if (m[2] === 'PACK') res.push({ code: c, nom: 'Pack complet, ' + p.nom, prix: p.pack });
    else {
      const t = p.chapitres[m[2] - 1];
      if (!t || codes.includes(m[1] + '-PACK')) return null;
      res.push({ code: c, nom: t + ' (' + p.nom + ')', prix: CHAPITRE });
    }
  }
  return res.length ? res : null;
}

// Liste des fichiers auxquels une commande donne droit.
function fichiers(codes) {
  const res = [];
  for (const c of codes) {
    const [k, n] = c.split('-');
    const p = PACKS[k];
    const un = (i) => res.push({ code: k + '-' + i, titre: p.chapitres[i - 1], matiere: p.nom });
    if (n === 'PACK') p.chapitres.forEach((_, i) => un(i + 1));
    else un(+n);
  }
  return res;
}

function dechiffrer(buf) {
  const cle = Buffer.from(process.env.FICHES_CLE || '', 'hex');
  if (cle.length !== 32) throw new Error('FICHES_CLE manquante ou incorrecte');
  const d = crypto.createDecipheriv('aes-256-gcm', cle, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

module.exports = { VENDEURS, estTest, actifs, racine, stripe, lignes, fichiers, dechiffrer };
