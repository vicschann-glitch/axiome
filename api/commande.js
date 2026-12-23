const crypto = require('crypto');
const { VENDEURS, estTest, actifs, racine, stripe, lignes, verifier } = require('./_lib/outils.js');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  // GET : quels comptes Stripe sont branchés ? Un compte en mode test n'apparaît qu'avec ?essai=1.
  if (req.method === 'GET') {
    const essai = /[?&]essai=1/.test(req.url);
    const etat = verifier();
    const vendeurs = etat === true ? actifs().filter((v) => essai || !estTest(v)) : [];
    return res.status(200).json(essai ? { vendeurs, fiches: etat === true ? 'ok' : etat } : { vendeurs });
  }
  if (req.method !== 'POST') return res.status(405).json({ erreur: 'Méthode non autorisée.' });
  try {
    const site = racine(req);
    if (req.headers.origin && req.headers.origin !== site) return res.status(403).json({ erreur: 'Origine refusée.' });
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const codes = Array.isArray(b.codes) ? b.codes.map(String) : [];
    const l = codes.length <= 100 ? lignes(codes) : null;
    const nom = String(b.nom || '').trim().slice(0, 120);
    const email = String(b.email || '').trim();
    const v = actifs().includes(b.vendeur) ? b.vendeur : null;
    if (!l) return res.status(400).json({ erreur: 'Votre sélection n’est pas valable. Rechargez la page.' });
    if (!nom || email.length > 200 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return res.status(400).json({ erreur: 'Vérifiez votre nom et votre adresse e-mail.' });
    if (b.cgv !== true || b.immediat !== true) return res.status(400).json({ erreur: 'Les deux cases sont à cocher.' });
    if (!v || verifier() !== true) return res.status(503).json({ erreur: 'La vente n’est pas encore ouverte.' });
    const total = l.reduce((s, x) => s + x.prix, 0);
    if (total !== b.total) return res.status(409).json({ erreur: 'Le prix a changé. Rechargez la page.' });

    const d = new Date().toISOString();
    const num = v + d.slice(2, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    const cle = crypto.randomBytes(16).toString('hex');
    const meta = {
      commande: num, cle, nom, email,
      codes: codes.slice(0, 60).join(' '), codes2: codes.slice(60).join(' '),
      cgv: 'acceptées le ' + d + ' (version du 23/12/2026)',
      retractation: 'accès immédiat demandé et perte du droit reconnue le ' + d,
      telechargements: '0',
    };
    const f = {
      mode: 'payment', locale: 'fr', customer_email: email, client_reference_id: num,
      success_url: site + '/mes-fiches.html?v=' + v + '&s={CHECKOUT_SESSION_ID}',
      cancel_url: site + '/fiches.html?retour=1#packs',
      'adaptive_pricing[enabled]': 'false',
      'payment_intent_data[receipt_email]': email,
      'payment_intent_data[description]': 'Fiches de révision Axiome, commande ' + num + '. Vendeur : ' + VENDEURS[v].nom + '. Vos fiches : ' + site + '/mes-fiches.html?v=' + v + '&c=' + cle,
      'metadata[commande]': num,
    };
    for (const k in meta) if (meta[k]) f['payment_intent_data[metadata][' + k + ']'] = meta[k];
    l.forEach((x, i) => {
      f['line_items[' + i + '][quantity]'] = '1';
      f['line_items[' + i + '][price_data][currency]'] = 'eur';
      f['line_items[' + i + '][price_data][unit_amount]'] = String(x.prix);
      f['line_items[' + i + '][price_data][product_data][name]'] = x.nom;
    });
    const s = await stripe(v, 'POST', 'checkout/sessions', f);
    return res.status(200).json({ url: s.url });
  } catch (e) {
    console.error('commande', e.message);
    return res.status(502).json({ erreur: 'Le paiement n’a pas pu s’ouvrir. Réessayez dans un instant.' });
  }
};
