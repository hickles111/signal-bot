/*
  FLIP BOT - tells you on Discord about things you could resell for at least 25 pounds profit.
    1. Used pairs and jackets listed too cheaply on eBay UK (eBay's official API), including
       misspelt or vague listings, auctions about to end cheaply, and sellers worth making an offer to
    2. Shop sale trainers, from the public hotukdeals feed (Sports Direct, Flannels, JD, End and more)
  Runs free on Cloudflare Workers. It never buys anything.

  SETTINGS TO ADD IN CLOUDFLARE (Settings > Variables and Secrets)
    DISCORD_WEBHOOK   secret   the webhook link for the channel you want alerts in
    EBAY_APP_ID       secret   your eBay "App ID (Client ID)", production       (shop deals work without
    EBAY_CERT_ID      secret   your eBay "Cert ID (Client Secret)", production   these two)
    PRICES            text     what each model really sells for, used, from eBay "Sold items"
                               e.g.  xt6 95, nb990v6 100, kayano14 70
    PRICES_NEW        text     the same, but for brand new pairs, e.g.  xt6 130, kayano14 110
    PRICES_DATE       text     the day you checked them, e.g. 2026-12-28
  Also add: a KV binding called FLIPS, and a cron trigger of  * * * * *

  A model with no price in PRICES is ignored. After 30 days the bot stops and asks you to re-check.
*/

const VERSION = "1.2";

// ---------------------------------------------------------------- rules you can change
const RULES = {
  minProfit: 25,          // pounds left after every cost below
  minReturn: 0.5,         // and at least 50% on top of what you paid
  haircut: 0.10,          // assume you sell for 10% less than your sold price
  outCosts: 5,            // postage and packaging when you sell
  unknownPostage: 5,      // if eBay doesn't say what postage costs
  tooCheap: 0.30,         // under 30% of the sold price = likely fake or faulty, so a different alert
  minFeedback: 20,        // seller must have at least this many ratings
  minPositive: 98,        // and this % positive
  minPhotos: 3,
  shoeSizes: [8, 8.5, 9, 9.5, 10],
  clothesSizes: ["M", "L", "XL"],
  priceDays: 30,          // sold prices older than this are not trusted
  lookBackHours: 8,       // so overnight listings are picked up in the morning
  startHour: 6,           // UK time; it rests from midnight to 6am to stay inside eBay's daily limit
  searchesPerRun: 3,
  maxDetailsPerRun: 6,
  maxDetailsPerDay: 500,  // keeps the whole day under eBay's limit of 5,000 requests
  auctionMinutes: 35,     // how long before the end to look at an auction
  auctionRoom: 0.8,       // the bid must still be under 80% of your limit
  offerHour: 18,          // when the daily "make an offer" list is posted
  offerAge: 10,           // only listings that have sat unsold for this many days
  offerStretch: 1.3,      // and are priced up to 30% over your limit
  shopPostage: 5,         // what a shop usually charges for delivery
  shopMaxPrice: 60,       // shop deals above this are ignored unless you've given a new price for that model
  shopPerDay: 10,         // most shop deals to post in a day
  shopEvery: 10,          // minutes between looks at the feed
};

// ---------------------------------------------------------------- what to look for
// Spelt loosely on purpose: most people search the right spelling, so misspelt listings get fewer buyers.
const NB = /\bnew\s?b[ae]l+[ae]n[cs]e?s?\b|\bnb\b/i;
const SALOMON = /\bs[aeo]l+[aeo]m[aeo]n+s?\b/i, ASICS = /\ba[sc]+ic+s?\b/i, KAYANO14 = /\bk[aey]{1,2}[aey]?n+o[\s-]?14\b/i, CARHARTT = /\bcar+h+[ae]?r*t+\b/i, STONE = /\bstone?\s?is?land\b/i;
const MODELS = [
  { id: "xt6", brand: "salomon", name: "Salomon XT-6", kind: "shoe", all: [SALOMON, /\bxt[\s-]?6\b/i],
    not: /expanse|pathway|xt[\s-]?4|xt[\s-]?wings|quest|speedcross/i, label: "tongue label with the L-number" },
  { id: "nb990v2", brand: "new balance", name: "New Balance 990v2", kind: "shoe", all: [NB, /\bm?990\s?v2\b|\bm990[a-z]{2}2\b/i], label: "size label with the M990..2 code" },
  { id: "nb990v3", brand: "new balance", name: "New Balance 990v3", kind: "shoe", all: [NB, /\bm?990\s?v3\b|\bm990[a-z]{2}3\b/i], label: "size label with the M990..3 code" },
  { id: "nb990v4", brand: "new balance", name: "New Balance 990v4", kind: "shoe", all: [NB, /\b[mu]?990\s?v4\b|\b[mu]990[a-z]{2}4\b/i], label: "size label with the 990..4 code" },
  { id: "nb990v5", brand: "new balance", name: "New Balance 990v5", kind: "shoe", all: [NB, /\bm?990\s?v5\b|\bm990[a-z]{2}5\b/i], label: "size label with the M990..5 code" },
  { id: "nb990v6", brand: "new balance", name: "New Balance 990v6", kind: "shoe", all: [NB, /\bu?990\s?v6\b|\bu990[a-z]{2}6\b/i], label: "size label with the U990..6 code" },
  { id: "nb991", brand: "new balance", name: "New Balance 991", kind: "shoe", all: [NB, /\b[mu]?991(\s?v[12])?\b|\b[mu]991[a-z0-9]{2,4}\b/i], label: "size label and Made in UK tongue" },
  { id: "nb992", brand: "new balance", name: "New Balance 992", kind: "shoe", all: [NB, /\b[mu]?992\b|\b[mu]992[a-z]{2}\b/i], label: "size label and Made in USA tongue" },
  { id: "nb993", brand: "new balance", name: "New Balance 993", kind: "shoe", all: [NB, /\b[mu]?r?993\b|\bmr993[a-z]{2}\b/i], label: "size label and Made in USA tongue" },
  { id: "kayano14", brand: "asics", name: "ASICS Gel-Kayano 14", kind: "shoe", all: [ASICS, KAYANO14], label: "size label with the 1201A/1203A code" },
  { id: "detroit", brand: "carhartt", name: "Carhartt Detroit jacket", kind: "clothes", all: [CARHARTT, /\bdetroit\b/i],
    not: /vest|gilet|shirt|hoodie/i, label: "neck label and care label" },
  { id: "sisweat", brand: "stone island", name: "Stone Island sweatshirt or jumper", kind: "clothes", minFeedback: 100,
    all: [STONE, /sweat\s?shirt|crew\s?neck|jumper|sweater|\bknit/i],
    not: /hoodie|\bt-?shirt|\bpolo\b|shadow project/i, label: "Certilogo code, then check it at certilogo.com" },
];

const NB990 = ["nb990v2", "nb990v3", "nb990v4", "nb990v5", "nb990v6"];
const SEARCHES = [
  { q: "salomon xt-6", ids: ["xt6"] },
  { q: "new balance 990", ids: NB990 },
  { q: "new balance 991", ids: ["nb991"] },
  { q: "new balance 992", ids: ["nb992"] },
  { q: "new balance 993", ids: ["nb993"] },
  { q: "asics gel kayano 14", ids: ["kayano14"] },
  { q: "carhartt detroit jacket", ids: ["detroit"] },
  { q: "stone island sweatshirt", ids: ["sisweat"] },
  { q: "stone island jumper", ids: ["sisweat"] },
];
const TYPOS = [
  { q: "soloman xt6", ids: ["xt6"] }, { q: "saloman xt-6", ids: ["xt6"] }, { q: "solomon xt-6", ids: ["xt6"] },
  { q: "new ballance 990", ids: NB990 }, { q: "new balence 990", ids: NB990 }, { q: "nb 990", ids: NB990 },
  { q: "asics kyano 14", ids: ["kayano14"] }, { q: "asics gel kayno 14", ids: ["kayano14"] },
  { q: "carhart detroit jacket", ids: ["detroit"] },
];
// eBay needs a category when searching auctions and offers
const CATEGORY = { shoe: "15709", detroit: "57988", sisweat: "155183" };

const FEED = "https://www.hotukdeals.com/rss/tag/trainers";
const SHOP_BRANDS = /\b(nike|jordan|adidas|new balance|asics|salomon|hoka|on running|saucony|mizuno|birkenstock|timberland)\b/i;

// words that mean "not a normal, genuine, adult item"
const JUNK = /\b(box only|empty box|laces? only|just laces|insoles?|keyring|poster|badge only|button only|inspired|style of|ua (quality|pair|version)|(carhartt|stone island|salomon|new balance|asics)[ -](style|type|look)|(style|type) (detroit|trainers)|similar to|replica|reps?|fake|unauthori[sz]ed|1:1|dupe|bootleg|custom(ised|ized)?|job ?lot|bundle|joblot|wholesale|spares?|repairs?|faulty|damaged?|worn out|left (shoe )?only|right (shoe )?only|single shoe|odd sizes?|display only|read desc\w*)\b/i;
const KIDS = /\b(kids?|junior|juniors|jnr|boys?|girls?|toddler|infant|baby|youth|child(ren)?s?|gs|ps|td|age \d+|\d+ ?(yrs?|years?)|\d+-\d+ ?(yrs?|years?))\b/i;
const FLAWS = /\b(hole|holes|rips?|ripped|torn|tears?|tear in|heav(y|ily) (use|used|wear|creas\w*)|odou?r|smells?|smelly|squeak\w*|compressed|lost (its|their)|has gone|have gone|seconds|dyed|re-?dyed|repainted|sold as seen|as is|fakes?|not real|authenticity|snapped|broken?|broke|missing|shr(u|a|i)nk\w*|chewed|peel(ed|ing)|resoled|beaters?|washing machine|no refunds?|reps|sole separat\w*|coming away|unglu\w*|needs? (re)?glu\w*|cracked|crumbl\w*|heel drag|mud stain\w*|stain(s|ed|ing)?|bobbl\w*|fray(ed|ing)|heavily worn|very worn|not authentic|can'?t (confirm|verify|guarantee)|unsure if (real|genuine|authentic)|not sure if (real|genuine|authentic)|no returns as|smell of smoke|splash\w*|splatter\w*|paint (on|mark\w*|spots?)|(coming|come|bit) (loose|unstuck|apart)|loose sole|sole (is )?loose|worn through|splits?|discolou?r\w*|yellow(ed|ing)|(tread|sole|grip)s? (is |are )?(\w+ ){0,2}(gone|worn|bald)|dhgate|aliexpress|temu|pandabuy|told (these|they|it|this) (are|is|were|was) (genuine|real|authentic)|(certilogo|code|qr|badge)\b[^.]{0,30}\b(doesn'?t|does not|won'?t|not|no longer|isn'?t)|insoles? missing|missing insoles?|not original laces|replaced soles?|badge (is )?missing|missing (the )?badge|no badge|without (the )?badge)\b/i;
const NOT_FLAWS = /\b(100% (authentic|genuine|real)|smoke[ -]?(and pet )?free|no smells?|no odou?rs?)\b|\b(no|zero|without( any)?|free (of|from)|not any|never( any)?)\s+(\w+\s+){0,2}?(holes?|rips?|tears?|stains?|marks?|fraying|cracks?|damage|flaws?|bobbling)((\s*(,|or|and|\/)\s*)+(\w+\s+)?(holes?|rips?|tears?|stains?|marks?|fraying|cracks?|damage|flaws?|bobbling|heel drag))*/gi;

// A green alert needs the seller to say something clearly good about the condition.
const GOOD = /\b(((really|very|super) )?(excellent|great|very good|immaculate|perfect|amazing|fantastic|superb|lovely|good|mint|pristine|a1) (used |overall |worn |clean |pre-?owned )*(condition|cond|nick|shape)|immaculate|pristine|mint|(as|like|nearly|almost|basically|practically) new|brand new|bnwt|bnib|unworn|never worn|(barely|hardly|rarely|lightly) (been )?(worn|used)|(only )?(been )?worn (maybe |only |about |around |just )*(once|twice|a (few|couple|handful)|one|two|three|four|five|[1-5]) ?(of )?(times?|x)?|no (flaws|marks|damage|defects|faults|issues|signs of wear))\b/i;
const NOT_GOOD = /\b(not|isn'?t|aren'?t|wasn'?t|far from|apart from|except|other than|otherwise|but|however|although|though|despite|considering|for (their|its|the) (age|price|money)|sample|factory|china)\b/i;

// ---------------------------------------------------------------- pure logic (tested)
export function parsePrices(text) {
  const out = {};
  for (const part of String(text || "").split(/[,\n;]+/)) {
    const m = part.trim().match(/^([a-z0-9]+)\s*[=: ]\s*£?\s*(\d+(?:\.\d+)?)$/i);
    if (m && MODELS.some(x => x.id === m[1].toLowerCase()) && +m[2] > 0) out[m[1].toLowerCase()] = +m[2];
  }
  return out;
}

export function matchModel(text, ids) {
  const hits = MODELS.filter(m => (!ids || ids.includes(m.id)) && m.all.every(r => r.test(text)) && !(m.not && m.not.test(text)));
  return hits.length === 1 ? hits[0] : null;   // two models in one title = unclear, so skip
}

// "New Balance 990 size 9" with no version. The seller may not know what they have.
export const isVague990 = (title, ids) => (!ids || ids.includes("nb990v6")) && NB.test(title) && /\b[mu]?990\b/i.test(title) && !/\bv\s?\d\b|990v\d|\b(991|992|993)\b/i.test(title);

// Work out the version from the details or the style code (M990GL4, U990TB6...).
export function versionOf(item) {
  const text = [aspect(item, "Model"), aspect(item, "Style Code"), aspect(item, "MPN"), aspect(item, "Product Line"), item.shortDescription, words(item)].join(" ");
  const v = new Set([...text.matchAll(/990\s?v\s?([2-6])\b/gi), ...text.matchAll(/\b[MUW]990[A-Z]{2}([2-6])\b/g)].map(m => m[1]));
  return v.size === 1 ? "nb990v" + [...v][0] : null;
}

// What to do with a vague 990: use the real version if we can find it. If not, only go on when
// at least 3 versions have prices, so the cheapest one is a safe guess.
export function settle990(item, prices) {
  const v = versionOf(item);
  if (v) return prices[v] ? { model: MODELS.find(m => m.id === v) } : { no: "no sold price for that 990 version" };
  return NB990.filter(id => prices[id]).length >= 3 ? { model: MODELS.find(m => m.id === lowest990(prices)), unknown: true } : { no: "990 version unclear" };
}

const lowest990 = prices => { const have = NB990.filter(id => prices[id]); return have.length ? have.reduce((a, b) => prices[a] <= prices[b] ? a : b) : null; };

export function shoeSizesIn(text) {
  const found = new Set();
  const num = "(\\d{1,2}(?:\\.5| ?1/2|½)?)";
  const add = s => { const n = +s.replace(/ ?1\/2|½/, ".5"); if (n >= 2 && n <= 16) found.add(n); };
  for (const m of text.matchAll(new RegExp(`\\buk\\s*(?:men'?s\\s*|size\\s*|:\\s*)*${num}(?![\\d.])`, "gi"))) add(m[1]);
  // "9 UK" only counts when there's no "UK 9", or "XT-6 UK 9" would be read as a size 6
  if (!found.size) for (const m of text.matchAll(new RegExp(`(?<![\\w./-])${num}\\s*uk\\b`, "gi"))) add(m[1]);
  return [...found];
}

// The seller's own words, without the page code. Worked out once per item to save processing time.
const words = item => item._words ??= String(item.description || item.shortDescription || "").slice(0, 15000).replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|\s+/g, " ").trim().slice(0, 5000);

const aspect = (item, ...names) => {
  for (const n of names) {
    const a = (item.localizedAspects || []).find(x => x.name.toLowerCase() === n.toLowerCase());
    if (a && a.value) return String(a.value);
  }
  return "";
};

export function sizeOf(item, kind) {
  if (kind === "shoe") {
    const t = shoeSizesIn(item.title);
    const a = aspect(item, "UK Shoe Size", "UK Size").match(/\d{1,2}(\.5)?/);
    const all = new Set([...t, ...(a ? [+a[0]] : [])]);
    if (!all.size) return { ok: false, why: "size not clear" };
    if (all.size > 1) return { ok: false, why: "title and details give different sizes" };
    const n = [...all][0];
    return RULES.shoeSizes.includes(n) ? { ok: true, size: "UK " + n } : { ok: false, why: "size not in demand" };
  }
  const norm = s => ({ medium: "M", large: "L", "x-large": "XL", "extra large": "XL", xlarge: "XL" }[s.toLowerCase()] || s.toUpperCase());
  const a = aspect(item, "Size");
  const t = item.title.match(/(?:size[:\s]*|\s)(XXL|2XL|XL|XS|S|M|L|small|medium|large|x-large|extra large)(?=\s|$|[,)/-])/i);
  const vals = new Set([a && norm(a.trim()), t && norm(t[1])].filter(Boolean));
  if (!vals.size) return { ok: false, why: "size not clear" };
  if (vals.size > 1) return { ok: false, why: "title and details give different sizes" };
  const s = [...vals][0];
  return RULES.clothesSizes.includes(s) ? { ok: true, size: s } : { ok: false, why: "size not in demand" };
}

const r2 = n => Math.round(n * 100) / 100;

// The highest item price (or bid) that keeps the total within your limit.
export function maxPrice(item, model, sold) {
  const at = p => { const m = money({ ...item, price: { value: p } }, model, sold); return m.cost <= m.maxCost; };
  let p = Math.floor(sold); while (p > 0 && !at(p)) p--;
  return p;
}

export function money(item, model, sold) {
  const price = +(item.price && item.price.value);
  const ship = (item.shippingOptions || []).map(o => o.shippingCost && +o.shippingCost.value).filter(n => n >= 0);
  const postage = ship.length ? Math.min(...ship) : RULES.unknownPostage;
  // Private sellers: allow for eBay's buyer fee in case the API price leaves it out.
  const business = item.seller && item.seller.sellerAccountType === "BUSINESS";
  const buyerFee = business ? 0 : 0.10 + 0.07 * Math.min(price, 20) + 0.04 * Math.max(0, price - 20);
  const cost = price + postage + buyerFee;
  const sell = sold * (1 - RULES.haircut);
  const rate = model.kind === "shoe" && sell >= 100 ? 0.07 : 0.119;
  const fees = 1.2 * ((rate + 0.0035) * sell + 0.40);        // eBay business fees plus 20% VAT
  const left = sell - fees - RULES.outCosts;
  const maxCost = Math.min(left - RULES.minProfit, left / (1 + RULES.minReturn));
  return { price, cost: r2(cost), sell: r2(sell), profit: r2(left - cost), maxCost: r2(maxCost), ratio: cost / sold };
}

// Quick look at a search result. Returns null to ignore, or the model and sums.
export function firstLook(item, ids, prices, now) {
  const made = Date.parse(item.itemCreationDate || item.itemOriginDate || "");
  if (!made || now - made > RULES.lookBackHours * 3600e3) return null;
  if (!item.price || item.price.currency !== "GBP") return null;
  if (JUNK.test(item.title) || KIDS.test(item.title)) return null;
  const got = titleModel(item.title, ids, prices);
  if (!got) return null;
  const m = money(item, got.model, prices[got.model.id]);
  return m.cost <= m.maxCost ? { ...got, money: m } : null;
}

function titleModel(title, ids, prices) {
  const model = matchModel(title, ids);
  if (model) return prices[model.id] ? { model } : null;
  if (!isVague990(title, ids)) return null;
  const id = lowest990(prices);                 // judge it by the cheapest version until we know more
  return id ? { model: MODELS.find(m => m.id === id), vague: true } : null;
}

// Full check with the item's own page data. Every rule must pass.
export function fullCheck(item, model, sold, opts = {}) {
  const m = money(item, model, sold);
  const text = [item.shortDescription, item.conditionDescription, words(item)].join(" ").replace(NOT_FLAWS, " ");
  const s = item.seller || {};
  const photos = (item.image ? 1 : 0) + (item.additionalImages || []).length;
  const size = sizeOf(item, model.kind);
  const no = [];
  if (!opts.anyPrice && m.cost > m.maxCost) no.push("not enough profit");
  if (!size.ok) no.push(size.why);
  if (+(s.feedbackScore || 0) < (model.minFeedback || RULES.minFeedback)) no.push("seller has too little feedback");
  if (+(s.feedbackPercentage || 0) < RULES.minPositive) no.push("seller feedback below " + RULES.minPositive + "%");
  if (photos < RULES.minPhotos) no.push("too few photos");
  if (FLAWS.test(item.title) || FLAWS.test(text)) no.push("damage or doubt in the description");
  if (JUNK.test(item.title) || /\b(replica|inspired by|not genuine|box only|unauthori[sz]ed)\b/i.test(text)) no.push("not a normal genuine item");
  if (KIDS.test(item.title) || /child|kid|boy|girl|junior/i.test(aspect(item, "Department"))) no.push("kids' item");
  if (model.kind === "clothes" && (/\b(women'?s|womens|ladies|wmns)\b/i.test(item.title) || /women/i.test(aspect(item, "Department")))) no.push("women's cut");
  if (/fair|for parts/i.test(item.condition || "")) no.push("poor condition");
  const brand = aspect(item, "Brand");
  if (brand && !brand.toLowerCase().replace(/[^a-z]/g, "").startsWith(model.brand.replace(/ /g, ""))) no.push("brand doesn't match the title");
  const am = aspect(item, "Model");
  if (model.id.startsWith("nb990") && !opts.versionUnknown) {
    const v = am.match(/990\s?v(\d)/i);
    if (v && v[1] !== model.id.slice(-1)) no.push("model doesn't match the title");
  }
  if ((item.estimatedAvailabilities || []).some(a => a.estimatedAvailabilityStatus === "OUT_OF_STOCK")) no.push("already sold");
  const said = [item.conditionDescription, words(item)].filter(Boolean).join(" ").trim().slice(0, 240);
  const raw = [item.title, item.conditionDescription, item.shortDescription, words(item)].filter(Boolean).join(". ");
  const vouched = (GOOD.test(raw) || /^new|excellent/i.test(item.condition || "")) && !NOT_GOOD.test(raw);
  const suspicious = m.ratio < RULES.tooCheap;
  return { pass: no.length === 0, level: suspicious && !opts.auction ? "orange" : opts.versionUnknown ? "yellow" : vouched ? "green" : "yellow", vouched, no, said, size: size.size, money: m, photos };
}

export function pricesAge(dateText, now) {
  const t = Date.parse(dateText || "");
  return t ? Math.floor((now - t) / 864e5) : null;
}

// ---------------------------------------------------------------- shop deals
const plain = t => { let x = String(t || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"); for (let i = 0; i < 2; i++) x = x.replace(/&#0?39;|&apos;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&pound;|&#163;/g, "£").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"); return x.trim(); };

export function readFeed(xml) {
  return (xml.match(/<item[\s>][\s\S]*?<\/item>/g) || []).map(b => {
    const tag = n => plain((b.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`)) || [])[1]);
    const mer = (b.match(/<pepper:merchant\b[^>]*>/) || [""])[0];
    const at = n => plain((mer.match(new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`)) || mer.match(new RegExp(`\\b${n}\\s*=\\s*'([^']*)'`)) || [])[1]);
    const pr = at("price").replace(/,/g, "").match(/£\s*(\d+(?:\.\d+)?)|^(\d+(?:\.\d+)?)\s*(?:£|GBP)?$/);
    return { id: (tag("guid") || tag("link")).slice(-200), title: tag("title"), link: tag("link") || tag("guid"), shop: at("name"), price: pr ? +(pr[1] || pr[2]) : null, time: Date.parse(tag("pubDate")) || 0,
      image: (b.match(/<media:(?:content|thumbnail)\b[^>]*\burl="(https:[^"]+)"/) || [])[1] };
  });
}

// Which of the sizes people want does a post offer? null means it doesn't say.
export function sizesOffered(title) {
  const at = title.search(/\bsizes?\b|\buk\s*\d/i);
  if (at < 0) return null;
  const t = title.slice(at).replace(/£\s*[\d.]+/g, " ");
  const has = new Set(); let any = false;
  const rest = t.replace(/(\d{1,2}(?:\.5)?)\s*(?:-|–|to|through)\s*(?:uk\s*)?(\d{1,2}(?:\.5)?)/gi, (_, a, b) => { any = true; for (const n of RULES.shoeSizes) if (n >= +a && n <= +b) has.add(n); return " "; });
  for (const m of rest.matchAll(/(?<![\d.])(\d{1,2}(?:\.5)?)(?![\d.])/g)) if (+m[1] >= 2 && +m[1] <= 16) { any = true; if (RULES.shoeSizes.includes(+m[1])) has.add(+m[1]); }
  return any ? [...has].sort((a, b) => a - b) : null;
}

const newMoney = (price, model, sold) => money({ price: { value: price }, shippingOptions: [{ shippingCost: { value: RULES.shopPostage } }], seller: { sellerAccountType: "BUSINESS" } }, model, sold);

// The lowest typical eBay price at which this deal still leaves enough profit.
export function mustSellFor(price) {
  for (let s = 10; s < 2000; s++) { const m = newMoney(price, { kind: "shoe" }, s); if (m.cost <= m.maxCost) return s; }
  return null;
}

export function searchName(title) {
  const t = title.replace(/\([^)]*\)?/g, " ").replace(/\bsizes?\b.*$/i, " ").replace(/\b(men'?s|mens|unisex|adults?)\b/gi, " ");
  const cut = t.split(/\b(?:trainers?|shoes?|sneakers?|boots?)\b/i)[0];
  return (cut.trim().split(/\s+/).length >= 3 ? cut : t).replace(/[^\w\s'.-]/g, " ").replace(/\s+/g, " ").trim().split(" ").slice(0, 7).join(" ");
}

export function shopCheck(d, pricesNew, now) {
  if (!d.time || now - d.time > RULES.lookBackHours * 3600e3 || !d.price || !d.title) return null;
  if (KIDS.test(d.title) || JUNK.test(d.title) || /\b(women'?s|womens|ladies|wmns)\b/i.test(d.title) || /\b(refurb\w*|used|pre-?owned|expired|sandals?|sliders?|slides?|socks?)\b/i.test(d.title)) return null;
  const sizes = sizesOffered(d.title);
  if (sizes && !sizes.length) return null;
  const model = matchModel(d.title);
  if (model && model.kind === "shoe" && pricesNew[model.id]) {
    const m = newMoney(d.price, model, pricesNew[model.id]);
    return m.cost <= m.maxCost ? { level: "green", model, money: m, sizes } : null;
  }
  if (d.price > RULES.shopMaxPrice || !SHOP_BRANDS.test(d.title)) return null;
  return { level: "blue", needs: mustSellFor(d.price), sizes };
}

export function shopMessage(n, d, r, now) {
  const mins = Math.max(0, Math.round((now - d.time) / 60000));
  const name = r.model ? r.model.name : searchName(d.title);
  const link = "https://www.ebay.co.uk/sch/i.html?_nkw=" + encodeURIComponent(name) + "&LH_Sold=1&LH_Complete=1&LH_PrefLoc=1&LH_ItemCondition=1000";
  const lines = [`*${d.title}*`, "",
    r.level === "green" ? `**You pay about ${gbp(r.money.cost)}** with delivery (never go over ${gbp(r.money.maxCost)})\nShould sell for about ${gbp(r.money.sell)}, leaving about **${gbp(r.money.profit)} profit** after fees and postage`
      : `You pay about ${gbp(d.price + RULES.shopPostage)} with delivery\n**Only worth it if new pairs sell for ${gbp(r.needs)} or more**`,
    r.sizes ? `Good sizes: UK ${r.sizes.join(", ")}` : "Sizes aren't in the title, so check",
    `Posted on hotukdeals ${mins < 90 ? mins + " min" : Math.round(mins / 60) + " hours"} ago`, "",
    "**Before you buy**", `1. [See what new pairs sold for](${link}). Look for several recent sales in your size.`,
    "2. Check how long you have to return it.", "3. Sell it on eBay or Depop. Vinted doesn't allow new shop stock."];
  return { content: r.level === "green" ? "@everyone" : "", embeds: [{ title: `${r.level === "green" ? "🟢 Shop deal worth buying" : "🔵 Shop deal to check"} #${n}: ${gbp(d.price)} at ${d.shop || "a shop"}`.slice(0, 250),
    url: /^https:\/\//.test(d.link) ? d.link : undefined, color: r.level === "green" ? 0x1f9d55 : 0x2f7de1, description: lines.join("\n").slice(0, 4000), thumbnail: d.image ? { url: d.image } : undefined }] };
}

// ---------------------------------------------------------------- talking to eBay and Discord
let token = null, tokenEnds = 0;
const seenHere = new Set();

async function ebayToken(env) {
  if (token && Date.now() < tokenEnds) return token;
  const r = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + btoa(String(env.EBAY_APP_ID).trim() + ":" + String(env.EBAY_CERT_ID).trim()) },
    body: "grant_type=client_credentials&scope=" + encodeURIComponent("https://api.ebay.com/oauth/api_scope"),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("eBay didn't accept the keys (" + r.status + " " + (j.error_description || j.error || "") + ")");
  token = j.access_token; tokenEnds = Date.now() + (j.expires_in - 300) * 1000;
  return token;
}

async function ebay(env, path) {
  const r = await fetch("https://api.ebay.com/buy/browse/v1/" + path, { headers: {
    Authorization: "Bearer " + (await ebayToken(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_GB", "X-EBAY-C-ENDUSERCTX": "contextualLocation=country%3DGB" } });
  if (r.status === 404) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) token = null;
    const e = (j.errors && j.errors[0]) || {};
    throw new Error("eBay search refused (" + r.status + " " + (e.longMessage || e.message || "") + ")");
  }
  return j;
}

async function discord(env, body) {
  const r = await fetch(String(env.DISCORD_WEBHOOK).trim(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "Flip Bot", allowed_mentions: { parse: ["everyone"] }, ...body }) });
  if (!r.ok) throw new Error("Discord refused the message (" + r.status + ")");
}

const gbp = n => "£" + n.toFixed(2).replace(/\.00$/, "");

export function alertMessage(n, item, model, res, now, notes = []) {
  const m = res.money, s = item.seller || {};
  const mins = Math.max(0, Math.round((now - Date.parse(item.itemCreationDate || item.itemOriginDate)) / 60000));
  const soldLink = "https://www.ebay.co.uk/sch/i.html?_nkw=" + encodeURIComponent(model.name + " " + res.size) + "&LH_Sold=1&LH_Complete=1&LH_PrefLoc=1";
  const lines = [
    `**You pay about ${gbp(m.cost)}** (never go over ${gbp(m.maxCost)})`,
    `Should sell for about ${gbp(m.sell)}, leaving about **${gbp(m.profit)} profit** after fees and postage`,
    `${res.size} · ${item.condition || "Used"} · ${res.photos} photos · listed ${mins} min ago`,
    `Seller: ${s.feedbackScore} ratings, ${s.feedbackPercentage}% positive`,
    (item.buyingOptions || []).includes("BEST_OFFER") ? `Takes offers, so try ${gbp(Math.round(m.price * 0.85))} first` : null,
    ...notes,
    res.said ? `Seller says: “${res.said}”` : "Seller wrote no description, so check the photos closely",
    "",
    "**Before you buy**",
    `1. Look for the ${model.label}. If it isn't in the photos, ask.`,
    `2. [Check recent sold prices](${soldLink})`,
  ].filter(x => x !== null);
  const look = { green: ["🟢 Worth buying", 0x1f9d55, ""], yellow: ["🟡 Read the description", 0xe0b400, "The price works, but the seller doesn't clearly say it's in good condition.\n\n"], orange: ["🟠 Suspiciously cheap", 0xe08a00, "This is so cheap it could be fake or faulty. Only buy if the label checks out.\n\n"] }[res.level];
  return { content: res.level === "green" ? "@everyone" : "", embeds: [{
    title: `${look[0]} #${n}: ${model.name}`.slice(0, 250),
    url: item.itemWebUrl, color: look[1],
    description: look[2] + `*${item.title}*\n\n` + lines.join("\n"),
    thumbnail: item.image && item.image.imageUrl ? { url: item.image.imageUrl } : undefined,
  }] };
}

// ---------------------------------------------------------------- one run, every minute
const ukParts = now => Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(now)).map(p => [p.type, p.value]));

const hasKeys = env => !!(env.EBAY_APP_ID && env.EBAY_CERT_ID);
const isFresh = (env, now) => { const a = pricesAge(env.PRICES_DATE, now); return a !== null && a >= -1 && a <= RULES.priceDays; };

export async function setup(env) {
  // One message whenever the settings change, so you know it's working.
  const stamp = [VERSION, env.PRICES || "", env.PRICES_NEW || "", env.PRICES_DATE || "", hasKeys(env)].join("|");
  if (stamp === setup.stamp || (await env.FLIPS.get("setup")) === stamp) { setup.stamp = stamp; return; }
  const prices = parsePrices(env.PRICES), news = parsePrices(env.PRICES_NEW), fresh = isFresh(env, Date.now());
  const list = p => MODELS.filter(m => p[m.id]).map(m => `${m.name} (${gbp(p[m.id])})`).join(", ");
  let ebayLine = "⚪ **eBay search is off** until you add your eBay keys.";
  if (hasKeys(env)) { try { await ebay(env, "item_summary/search?q=" + encodeURIComponent(SEARCHES[0].q) + "&limit=1"); ebayLine = "✅ **Connected to eBay.** " + (list(prices) ? "Watching used: " + list(prices) : "Not watching anything yet, because PRICES is empty."); }
    catch (e) { ebayLine = "❌ **eBay isn't working:** " + e.message.slice(0, 300); await env.FLIPS.put("problem:ebay", "1", { expirationTtl: 6 * 3600 }); } }
  await discord(env, { content: ["**Flip Bot is on.**", "✅ **Shop deals are on.** " + (list(news) ? "New prices set for: " + list(news) : "Trainers up to " + gbp(RULES.shopMaxPrice) + " will be posted for you to check."), ebayLine,
    !fresh && (list(prices) || list(news)) ? "⚠️ PRICES_DATE is missing or over 30 days old, so your sold prices aren't being used." : ""].filter(Boolean).join("\n").slice(0, 1900) });
  await env.FLIPS.put("setup", stamp); setup.stamp = stamp;
}

export async function shops(env, now) {
  const uk = ukParts(now), today = `${uk.year}-${uk.month}-${uk.day}`;
  if (+uk.hour % 24 < RULES.startHour || Math.floor(now / 60000) % RULES.shopEvery !== 3) return null;
  const r = await fetch(FEED, { headers: { "User-Agent": "FlipBot/" + VERSION + " (personal feed reader)", Accept: "application/rss+xml" } });
  if (!r.ok) throw new Error("The hotukdeals feed didn't answer (" + r.status + ")");
  const deals = readFeed(await r.text()), news = isFresh(env, now) ? parsePrices(env.PRICES_NEW) : {};
  const out = { deals: deals.length, posted: 0 };
  if (!deals.length) throw new Error("The hotukdeals feed was empty, so its layout may have changed");
  let n = null;
  for (const d of deals) {
    const c = shopCheck(d, news, now), key = "d:" + d.id;
    if (!c || seenHere.has(key)) continue;
    if ((await env.FLIPS.get(key)) !== null) { seenHere.add(key); continue; }
    if (n === null) n = +(await env.FLIPS.get("shops:" + today) || 0);
    if (c.level === "blue" && n >= RULES.shopPerDay) continue;
    const num = +(await env.FLIPS.get("count") || 0) + 1;
    await discord(env, shopMessage(num, d, c, now));
    await env.FLIPS.put("count", String(num));
    await env.FLIPS.put(key, "1", { expirationTtl: 3 * 86400 }); seenHere.add(key);
    if (c.level === "blue") await env.FLIPS.put("shops:" + today, String(++n), { expirationTtl: 3 * 86400 });
    out.posted++;
  }
  return out;
}

const WHERE = "priceCurrency:GBP,itemLocationCountry:GB,conditionIds:{1000|1500|2990|3000}";
const readDay = async (env, today) => JSON.parse(await env.FLIPS.get("day:" + today) || '{"checked":0,"alerts":0,"why":{}}');

// ---- auctions about to end while the bidding is still low
export async function auctions(env, now) {
  const uk = ukParts(now), hour = +uk.hour % 24, minute = Math.floor(now / 60000);
  const prices = parsePrices(env.PRICES);
  if (hour < RULES.startHour || minute % 2 !== 1 || !hasKeys(env) || !isFresh(env, now)) return null;
  const searches = SEARCHES.filter(s => s.ids.some(id => prices[id]));
  if (!searches.length) return null;
  const s = searches[Math.floor(minute / 2) % searches.length], cat = CATEGORY[s.ids[0]] || CATEGORY.shoe;
  const iso = t => new Date(t).toISOString().slice(0, 19) + "Z";
  const filter = encodeURIComponent(`buyingOptions:{AUCTION},itemEndDate:[${iso(now + 4 * 6e4)}..${iso(now + RULES.auctionMinutes * 6e4)}],${WHERE.replace("priceCurrency:GBP,", "")}`);
  const res = await ebay(env, `item_summary/search?q=${encodeURIComponent(s.q)}&category_ids=${cat}&sort=endingSoonest&limit=20&filter=${filter}`);
  const out = { auctions: 0, alerts: 0 }, today = `${uk.year}-${uk.month}-${uk.day}`, d = await readDay(env, today);
  let looked = false;
  for (const it of (res && res.itemSummaries) || []) {
    out.auctions++;
    const c = auctionLook(it, s.ids, prices, now), key = "a:" + it.itemId;
    if (!c || seenHere.has(key) || out.alerts >= 3 || d.checked >= RULES.maxDetailsPerDay) continue;
    if ((await env.FLIPS.get(key)) !== null) { seenHere.add(key); continue; }
    const full = await ebay(env, "item/" + encodeURIComponent(it.itemId));
    const item = full && { ...it, ...full, price: c.bid };
    const v = item && c.vague ? settle990(item, prices) : { model: c.model };
    const model = v.model, unknown = !!v.unknown;
    d.checked++; looked = true;
    const r = item && !v.no ? fullCheck(item, model, prices[model.id], { auction: true, versionUnknown: unknown }) : { pass: false };
    if (r.pass) {
      const n = +(await env.FLIPS.get("count") || 0) + 1;
      await discord(env, auctionMessage(n, item, model, r, now, prices[model.id], unknown));
      await env.FLIPS.put("count", String(n)); out.alerts++; d.alerts++;
    }
    await env.FLIPS.put(key, "1", { expirationTtl: 86400 }); seenHere.add(key);
  }
  if (looked) await env.FLIPS.put("day:" + today, JSON.stringify(d), { expirationTtl: 3 * 86400 });
  return out;
}

export function auctionLook(it, ids, prices, now) {
  const left = (Date.parse(it.itemEndDate || "") - now) / 60000;
  if (!(left > 2 && left <= RULES.auctionMinutes + 2) || JUNK.test(it.title) || KIDS.test(it.title)) return null;
  const bid = it.currentBidPrice || it.price, got = titleModel(it.title, ids, prices);
  if (!got || !bid || bid.currency !== "GBP") return null;
  const m = money({ ...it, price: bid }, got.model, prices[got.model.id]);
  return m.cost <= m.maxCost * RULES.auctionRoom ? { ...got, bid } : null;
}

export function auctionMessage(n, item, model, r, now, sold, unknown) {
  const left = Math.round((Date.parse(item.itemEndDate) - now) / 60000), top = maxPrice(item, model, sold), s = item.seller || {};
  return { content: r.vouched && !unknown ? "@everyone" : "", embeds: [{ title: `🔨 Auction ends in ${left} min #${n}: ${model.name}`.slice(0, 250), url: item.itemWebUrl, color: 0x8250df,
    description: [`*${item.title}*`, "", `**Never bid over ${gbp(top)}.** It's at ${gbp(+item.price.value)} now, with ${item.bidCount || 0} bid${item.bidCount === 1 ? "" : "s"}`,
      `Bid your top price once, in the last few seconds`, `${r.size} · ${item.condition || "Used"} · seller ${s.feedbackScore} ratings, ${s.feedbackPercentage}%`,
      unknown ? "⚠️ The 990 version isn't clear, so your limit is based on the cheapest one" : null, r.said ? `Seller says: “${r.said}”` : "Seller wrote no description, so check the photos closely", "", `Check the ${model.label} before you bid.`].filter(x => x !== null).join("\n"),
    thumbnail: item.image && item.image.imageUrl ? { url: item.image.imageUrl } : undefined }] };
}

// ---- once a day: things that haven't sold and are just over your limit
export async function offers(env, now) {
  const uk = ukParts(now), today = `${uk.year}-${uk.month}-${uk.day}`, prices = parsePrices(env.PRICES);
  if (+uk.hour % 24 !== RULES.offerHour || !hasKeys(env) || !isFresh(env, now)) return null;
  const searches = SEARCHES.filter(s => s.ids.some(id => prices[id])), step = +uk.minute, key = "offers:" + today;
  if (!searches.length || step > searches.length) return null;
  const list = JSON.parse(await env.FLIPS.get(key) || "[]");

  if (step === searches.length) {                 // last step: post the best five
    if (!list.length) return { offers: 0 };
    const best = list.sort((a, b) => a.over - b.over).slice(0, 5);
    await discord(env, { embeds: [{ title: "🤝 Worth making an offer today", color: 0x1a7f9c, description: "These haven't sold and are just over your limit.\n\n" + best.map(g => `**[${g.title.replace(/[\[\]]/g, "")}](${g.url})**\n${g.size} · asking ${gbp(g.ask)}. Start at ${gbp(Math.round(g.top * 0.85))}, and **don't go over ${gbp(g.top)}**`).join("\n\n").slice(0, 3800) }] });
    for (const g of best) await env.FLIPS.put("o:" + g.id, "1", { expirationTtl: 7 * 86400 });
    await env.FLIPS.put(key, "[]", { expirationTtl: 86400 });
    return { offers: best.length };
  }

  const s = searches[step], high = Math.max(...s.ids.filter(id => prices[id]).map(id => prices[id]));   // one search a minute
  const before = new Date(now - RULES.offerAge * 864e5).toISOString().slice(0, 19) + "Z";
  const filter = encodeURIComponent(`buyingOptions:{BEST_OFFER},itemStartDate:[..${before}],price:[10..${high}],${WHERE}`);
  const res = await ebay(env, `item_summary/search?q=${encodeURIComponent(s.q)}&category_ids=${CATEGORY[s.ids[0]] || CATEGORY.shoe}&sort=price&limit=30&filter=${filter}`);
  const found = ((res && res.itemSummaries) || []).map(it => ({ it, ...offerLook(it, s.ids, prices) })).filter(f => f.model && !list.some(l => l.id === f.it.itemId)).sort((a, b) => a.over - b.over);
  let added = 0;
  for (const f of found.slice(0, 3)) {
    if ((await env.FLIPS.get("o:" + f.it.itemId)) !== null) continue;
    const full = await ebay(env, "item/" + encodeURIComponent(f.it.itemId));
    const r = full && fullCheck({ ...f.it, ...full }, f.model, prices[f.model.id], { anyPrice: true });
    if (r && r.pass) { list.push({ id: f.it.itemId, title: f.it.title, url: f.it.itemWebUrl, size: r.size, ask: +f.it.price.value, top: f.top, over: f.over }); added++; }
  }
  if (added) await env.FLIPS.put(key, JSON.stringify(list), { expirationTtl: 86400 });
  return { looked: s.q, added };
}

export function offerLook(it, ids, prices) {
  if (JUNK.test(it.title) || KIDS.test(it.title) || !it.price || it.price.currency !== "GBP") return null;
  const model = matchModel(it.title, ids);
  if (!model || !prices[model.id]) return null;
  const top = maxPrice(it, model, prices[model.id]), over = +it.price.value / top;
  return top >= 10 && over > 1 && over <= RULES.offerStretch ? { model, top, over } : null;
}

export async function run(env, now) {
  const uk = ukParts(now), hour = +uk.hour % 24, today = `${uk.year}-${uk.month}-${uk.day}`;
  if (hour < RULES.startHour) return { resting: true };
  if (!hasKeys(env)) return { ebay: "off" };

  const prices = parsePrices(env.PRICES);
  const fresh = isFresh(env, now);

  if (!Object.keys(prices).length) return { ebay: "no prices" };

  if (!fresh) {
    if (Object.keys(prices).length && (await env.FLIPS.get("stale")) === null) {
      await discord(env, { content: "⏸️ **Alerts are paused.** Your sold prices are over 30 days old. Re-check them, then update PRICES and PRICES_DATE." });
      await env.FLIPS.put("stale", today, { expirationTtl: 3 * 86400 });
    }
    return { paused: true };
  }

  const searches = SEARCHES.filter(s => s.ids.some(id => prices[id]));
  const out = { searched: 0, looked: 0, checked: 0, alerts: 0, reasons: [] };
  const minute = Math.floor(now / 60000), per = Math.min(RULES.searchesPerRun, searches.length);
  const picks = Array.from({ length: per }, (_, i) => searches[(minute * per + i) % searches.length]);
  const top = Math.max(...Object.values(prices));
  const filter = encodeURIComponent(`price:[10..${Math.ceil(top * 0.7)}],${WHERE}`);   // fixed price and offers are what eBay returns by default
  const typos = TYPOS.filter(s => s.ids.some(id => prices[id]));
  if (typos.length && minute % 2 === 0) picks.push(typos[Math.floor(minute / 2) % typos.length]);

  const lists = await Promise.all(picks.map(s => ebay(env, `item_summary/search?q=${encodeURIComponent(s.q)}&sort=newlyListed&limit=${hour === RULES.startHour ? 50 : 25}&filter=${filter}`)));
  const queue = [];
  lists.forEach((res, i) => { out.searched++;
    for (const it of (res && res.itemSummaries) || []) { out.looked++;
      if (seenHere.has(it.itemId) || queue.some(x => x.it.itemId === it.itemId)) continue;
      const look = firstLook(it, picks[i].ids, prices, now);
      if (look) queue.push({ it, look });
    } });

  let doneToday = queue.length ? (await readDay(env, today)).checked : 0;
  for (const { it, look } of queue) {
    if (out.checked >= RULES.maxDetailsPerRun || doneToday + out.checked >= RULES.maxDetailsPerDay) break;   // the rest wait for the next run
    if ((await env.FLIPS.get("i:" + it.itemId)) !== null) { seenHere.add(it.itemId); continue; }
    const full = await ebay(env, "item/" + encodeURIComponent(it.itemId));
    out.checked++;
    const item = full && { ...it, ...full };
    let model = look.model, unknown = false, stop = null; const notes = [];
    if (item && look.vague) {
      const v = settle990(item, prices);
      if (v.no) stop = v.no;
      else if (v.unknown) { model = v.model; unknown = true; notes.push("⚠️ The 990 version isn't clear, so the sums use the cheapest one. Ask for a photo of the size label"); }
      else { model = v.model; notes.push(`💡 The title only says 990, but the details point to a ${model.name}, so fewer people will find it`); }
    } else if (item && !item.title.toLowerCase().includes(model.brand)) notes.push("💡 The brand is misspelt, so fewer people will find it");
    const res = stop ? { pass: false, no: [stop] } : item ? fullCheck(item, model, prices[model.id], { versionUnknown: unknown }) : { pass: false, no: ["listing ended"] };
    if (res.pass) {
      const n = +(await env.FLIPS.get("count") || 0) + 1;
      await discord(env, alertMessage(n, item, model, res, now, notes));
      await env.FLIPS.put("count", String(n));
      out.alerts++;
    } else out.reasons.push(res.no[0]);
    await env.FLIPS.put("i:" + it.itemId, res.pass ? "alert" : "no", { expirationTtl: 3 * 86400 });
    seenHere.add(it.itemId);
  }

  if (out.checked) {
    const d = await readDay(env, today);
    d.checked += out.checked; d.alerts += out.alerts;
    for (const w of out.reasons) d.why[w] = (d.why[w] || 0) + 1;
    await env.FLIPS.put("day:" + today, JSON.stringify(d), { expirationTtl: 3 * 86400 });
  }
  if (hour === 21 && +uk.minute < 10 && (await env.FLIPS.get("summary")) !== today) {
    const d = await readDay(env, today);
    const why = Object.entries(d.why).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w, c]) => `${w} (${c})`).join(", ");
    await discord(env, { content: `📋 **Today:** ${d.checked} cheap listings checked, ${d.alerts} worth an alert.` + (why ? ` Main reasons for saying no: ${why}.` : "") });
    await env.FLIPS.put("summary", today, { expirationTtl: 3 * 86400 });
  }
  return out;
}

export default {
  async scheduled(event, env) {
    const now = event.scheduledTime || Date.now();
    // Each part runs on its own, so a problem with one doesn't stop the other.
    for (const [name, job] of [["setup", () => setup(env)], ["shops", () => shops(env, now)], ["ebay", () => run(env, now)], ["auctions", () => auctions(env, now)], ["offers", () => offers(env, now)]]) {
      try { const r = await job(); if (r) console.log(name + " " + JSON.stringify(r)); }
      catch (e) {
        console.log(name + " problem: " + e.message);
        // Tell you once every 6 hours at most, not every minute.
        const key = "problem:" + (name === "shops" || name === "setup" ? name : "ebay");
        if (env.FLIPS && env.DISCORD_WEBHOOK && (await env.FLIPS.get(key)) === null) {
          await env.FLIPS.put(key, "1", { expirationTtl: 6 * 3600 });
          await discord(env, { content: "❌ **Flip Bot has a problem:** " + String(e.message).slice(0, 500) }).catch(() => {});
        }
      }
    }
  },
  async fetch() { return new Response("Flip Bot is running. Alerts go to Discord."); },
};
