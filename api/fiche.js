const { PDFDocument, StandardFonts, rgb, degrees } = require('./_lib/pdf-lib.js');
const { VENDEURS, estTest, actifs, stripe, lignes, fichiers, lireFiche } = require('./_lib/outils.js');

const JOURS = 90;
const FOIS = 3;
// Les polices standard des PDF n'ont que l'alphabet latin : le reste est remplacé.
const propre = (t) => String(t).normalize('NFC').replace(/[’‘]/g, "'").replace(/[łŁ]/g, (x) => (x === 'ł' ? 'l' : 'L'))
  .replace(/[^\x20-\x7E\xA1-\xFF€œŒ]/gu, (x) => { const b = x.normalize('NFD')[0]; return /[ -~]/.test(b) ? b : '?'; });
const euros = (c) => (c / 100).toFixed(2).replace('.', ',') + ' €';

async function paiement(v, q) {
  const s = q.get('s');
  const c = q.get('c');
  if (s && /^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(s)) {
    const x = await stripe(v, 'GET', 'checkout/sessions/' + s + '?expand[]=payment_intent.latest_charge');
    return x.payment_intent && typeof x.payment_intent === 'object' ? x.payment_intent : null;
  }
  if (c && /^[0-9a-f]{32}$/.test(c)) {
    const r = await stripe(v, 'GET', 'payment_intents/search?limit=1&expand[]=data.latest_charge&query=' + encodeURIComponent("metadata['cle']:'" + c + "'"));
    const p = r.data && r.data[0];
    return p && p.metadata.cle === c ? p : null;
  }
  return null;
}

async function marquer(buf, m, test) {
  const d = await PDFDocument.load(buf);
  if (test) while (d.getPageCount() > 2) d.removePage(d.getPageCount() - 1);
  const f = await d.embedFont(StandardFonts.Helvetica);
  const mail = propre(m.email);
  const bas = (test ? 'COMMANDE TEST - ' : '') + 'Exemplaire de ' + mail + ' - commande ' + m.commande + ' - diffusion interdite';
  for (const p of d.getPages()) {
    const { width, height } = p.getSize();
    const t = Math.min(7.5, (width - 40) / f.widthOfTextAtSize(bas, 1));
    p.drawText(bas, { x: (width - f.widthOfTextAtSize(bas, t)) / 2, y: 9, size: t, font: f, color: rgb(0.35, 0.35, 0.35) });
    const g = Math.min(30, (width * 0.8) / f.widthOfTextAtSize(mail, 1));
    const demi = (f.widthOfTextAtSize(mail, g) / 2) * Math.SQRT1_2;
    p.drawText(mail, { x: width / 2 - demi, y: height / 2 - demi, size: g, font: f, color: rgb(0.12, 0.23, 0.2), opacity: 0.08, rotate: degrees(45) });
  }
  return Buffer.from(await d.save());
}

async function confirmation(m, v, codes, pi) {
  const d = await PDFDocument.create();
  const n = await d.embedFont(StandardFonts.Helvetica);
  const g = await d.embedFont(StandardFonts.HelveticaBold);
  let p = d.addPage([595, 842]);
  let y = 780;
  const ecrire = (texte, o = {}) => {
    const f = o.gras ? g : n;
    const s = o.taille || 11;
    const lignesT = [];
    let l = '';
    for (const mot of propre(texte).split(' ')) {
      const e = l ? l + ' ' + mot : mot;
      if (f.widthOfTextAtSize(e, s) > 485 && l) { lignesT.push(l); l = mot; } else l = e;
    }
    lignesT.push(l);
    for (const t of lignesT) {
      if (y < 60) { p = d.addPage([595, 842]); y = 780; }
      p.drawText(t, { x: 55, y, size: s, font: f, color: rgb(0.12, 0.23, 0.2) });
      y -= s * 1.5;
    }
    y -= o.apres === undefined ? 6 : o.apres;
  };
  const date = new Date(pi.created * 1000).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long' });
  ecrire('Confirmation de commande et reçu', { gras: true, taille: 18, apres: 14 });
  ecrire('Commande ' + m.commande + ' du ' + date, { gras: true });
  ecrire('Vendeur : ' + VENDEURS[v].nom + ', entrepreneur individuel, SIRET ' + VENDEURS[v].siret + ', Axiome, contact@axiome-cours.fr');
  ecrire('Acheteur : ' + m.nom + ', ' + m.email, { apres: 16 });
  for (const x of lignes(codes) || []) ecrire(x.nom + ' : ' + euros(x.prix), { apres: 1 });
  y -= 8;
  ecrire('Total payé par carte : ' + euros(pi.amount_received), { gras: true });
  ecrire('TVA non applicable, art. 293 B du CGI. Cet achat n’ouvre pas droit au crédit d’impôt.', { apres: 16 });
  ecrire('Droit de rétractation', { gras: true });
  ecrire('Lors de la commande, vous avez demandé l’accès immédiat aux fiches, avant la fin du délai de 14 jours, et vous avez reconnu perdre votre droit de rétractation dès le premier téléchargement d’une fiche. Tant qu’aucune fiche n’a été téléchargée, vous pouvez renoncer au contrat sur https://www.axiome-cours.fr/retractation.html');
  ecrire('Utilisation', { gras: true });
  ecrire('Les fiches sont réservées à votre foyer. Vous pouvez les imprimer, mais pas les revendre, les transmettre ni les mettre en ligne. Chaque fiche peut être téléchargée pendant ' + JOURS + ' jours.');
  ecrire('Garantie', { gras: true });
  ecrire('Vous bénéficiez de la garantie légale de conformité pendant deux ans. Si un fichier est illisible ou incomplet, écrivez à contact@axiome-cours.fr. Conditions de vente complètes : https://www.axiome-cours.fr/cgu.html#fiches');
  return Buffer.from(await d.save());
}

function envoyer(res, buf, nom) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(nom + '.pdf'));
  // Par morceaux, car une réponse d'un seul bloc est limitée à 4,5 Mo chez Vercel.
  for (let i = 0; i < buf.length; i += 262144) res.write(buf.subarray(i, i + 262144));
  res.end();
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (req.method !== 'GET') return res.status(405).json({ erreur: 'Méthode non autorisée.' });
  let v;
  try {
    const q = new URL(req.url, 'http://x').searchParams;
    v = q.get('v');
    if (!actifs().includes(v)) return res.status(404).json({ erreur: 'Commande introuvable.' });
    let pi;
    try { pi = await paiement(v, q); } catch (e) { if (e.statut !== 404) throw e; }
    if (!pi || !pi.metadata || !pi.metadata.commande) return res.status(404).json({ erreur: 'Commande introuvable.' });
    if (pi.status !== 'succeeded') return res.status(402).json({ erreur: 'Le paiement n’est pas encore confirmé.' });
    if (pi.latest_charge && (pi.latest_charge.refunded || pi.latest_charge.amount_refunded > 0)) return res.status(403).json({ erreur: 'Cette commande a été remboursée.' });
    const m = pi.metadata;
    const codes = (m.codes + ' ' + (m.codes2 || '')).trim().split(' ');
    const liste = fichiers(codes);
    const f = q.get('f');
    if (f === 'confirmation') return envoyer(res, await confirmation(m, v, codes, pi), 'Confirmation ' + m.commande);
    if (Date.now() / 1000 - pi.created > JOURS * 86400) return res.status(410).json({ erreur: 'Le délai de téléchargement est dépassé. Écrivez-nous à contact@axiome-cours.fr.' });
    if (!f) return res.status(200).json({ commande: m.commande, email: m.email, test: estTest(v), fiches: liste });
    const fiche = liste.find((x) => x.code === f);
    if (!fiche) return res.status(404).json({ erreur: 'Cette fiche ne fait pas partie de la commande.' });
    const n = parseInt(m.telechargements || '0', 10);
    if (n >= liste.length * FOIS) return res.status(429).json({ erreur: 'Le nombre de téléchargements est atteint. Écrivez-nous à contact@axiome-cours.fr.' });
    const brut = lireFiche(f);
    const pdf = await marquer(brut, m, estTest(v));
    const maj = { 'metadata[telechargements]': String(n + 1) };
    if (!m.premier_telechargement) maj['metadata[premier_telechargement]'] = new Date().toISOString();
    await stripe(v, 'POST', 'payment_intents/' + pi.id, maj);
    return envoyer(res, pdf, f.split('-')[1] + ' ' + fiche.titre);
  } catch (e) {
    console.error('fiche', e.message);
    // En mode test seulement, on affiche la cause pour pouvoir la corriger.
    const detail = v && actifs().includes(v) && estTest(v) ? ' Détail (mode test) : ' + String(e.message).replace(/(sk|rk)_\w+/g, 'clé') : '';
    return res.status(502).json({ erreur: 'Le téléchargement n’a pas marché. Réessayez dans un instant.' + detail });
  }
};
