#!/usr/bin/env node
/**
 * Publishes the in-app help articles on the website, so search engines and AI assistants can find
 * and quote them:
 *
 *   docs/help/<slug>.html   one page per article (souravbaid.com/help/<slug>)
 *   docs/help/index.html    the list of articles, grouped (souravbaid.com/help)
 *   docs/llms.txt           a short guide to Arth and its pages for AI assistants (llmstxt.org)
 *   docs/llms-full.txt      every help article as plain markdown, in one file
 *   docs/sitemap.xml        the site's pages, the blog (BLOG_PAGES) and every help page
 *
 * Reads assets/docs/index.json (run scripts/build-docs-index.mjs first). The pages reuse the nav and
 * footer of docs/faq.html, so the site's look and links stay in one place. Run it after changing a
 * help article:  node scripts/build-docs-index.mjs && node scripts/build-help-site.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://souravbaid.com";
const PLAY = "https://play.google.com/store/apps/details?id=com.souravbaid.arth";
const DOCS = path.join(ROOT, "docs");
const OUT = path.join(DOCS, "help");
/** How Arth is described everywhere, so search engines and AI assistants tell it apart from other apps named Arth. */
export const TAGLINE = "Arth, a private SMS expense tracker and money manager for India";

/** The help list's sections, in order. An article in none of them goes under "More". */
const GROUPS = [
  ["Getting started", ["getting-started", "privacy-offline", "sms-detection", "catch-up", "review-queue", "biometric-lock", "backup-restore", "notifications", "preferences-region"]],
  ["Tracking spending", ["transactions", "categories", "merchant-categories", "merchant-aliases", "smart-rules", "smart-sms-templates", "sms-scan-runs", "payment-modes", "split-tender", "refunds", "transfers", "duplicate-detection", "tags", "voice-input", "excel-import", "bank-emails", "money-events", "recycle-bin", "audit-log"]],
  ["Accounts and balances", ["accounts", "reconciliation", "balance-sheet", "min-balance-alert", "loans", "investments", "kite-connect", "angel-one", "upstox", "dhan", "zebpay"]],
  ["Budgets and insights", ["budget", "insights", "reports", "home-cards", "financial-health-grade", "yoy-comparison", "check-ins", "projection-math", "simulator"]],
  ["Planning", ["yearly-plan", "goals-milestones", "salary-calculator", "fiscal-year", "risk-coverage", "reminders", "calendar-sync"]],
  ["Money with people", ["hisaab", "household"]],
  ["AI and extras", ["ai-in-arth", "on-device-ai", "export-for-ai", "vault"]],
];

// ── Markdown → HTML (the subset the help articles use) ──

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const anchor = (s) =>
  s
    .toLowerCase()
    .replace(/[*_`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function href(target, slugs) {
  if (/^(https?:|mailto:)/.test(target)) return target;
  if (target.startsWith("#") || target.startsWith("/")) return target;
  const [slug, hash] = target.split("#");
  if (slugs.has(slug)) return `/help/${slug}${hash ? `#${hash}` : ""}`;
  return null; // an in-app screen link: shown as plain text on the web
}

export function inline(text, slugs) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, target) => {
    const url = href(target.replace(/&amp;/g, "&"), slugs);
    const external = url && /^https?:/.test(url) && !url.startsWith(SITE);
    return url ? `<a href="${esc(url)}"${external ? ' target="_blank" rel="noopener"' : ""}>${label}</a>` : label;
  });
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, "$1<em>$2</em>");
  s = s.replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
}

export function markdown(md, slugs) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const isList = (l) => /^\s*([-*+]|\d+\.)\s+/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const level = Math.max(2, h[1].length);
      out.push(`<h${level} id="${anchor(h[2])}">${inline(h[2], slugs)}</h${level}>`);
      i++;
      continue;
    }
    if (line.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\||\|\s*$/g, "").split("|").map((c) => c.trim());
      const body = rows.filter((r, k) => !(k === 1 && /^\|[\s:|-]+\|?\s*$/.test(r)));
      const [head, ...rest] = body;
      out.push(
        `<div class="doc-tbl"><table><thead><tr>${cells(head).map((c) => `<th>${inline(c, slugs)}</th>`).join("")}</tr></thead><tbody>` +
          rest.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c, slugs)}</td>`).join("")}</tr>`).join("") +
          `</tbody></table></div>`,
      );
      continue;
    }
    if (line.startsWith(">")) {
      const quote = [];
      while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${markdown(quote.join("\n"), slugs)}</blockquote>`);
      continue;
    }
    if (isList(line)) {
      const items = [];
      while (i < lines.length && (isList(lines[i]) || (lines[i].trim() && /^\s+/.test(lines[i])) || (!lines[i].trim() && i + 1 < lines.length && isList(lines[i + 1]) && /^\s+/.test(lines[i + 1])))) {
        items.push(lines[i++]);
      }
      out.push(list(items, slugs));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\||>)/.test(lines[i]) && !isList(lines[i])) para.push(lines[i++].trim());
    out.push(`<p>${inline(para.join(" "), slugs)}</p>`);
  }
  return out.join("\n");
}

/** A list and the lists nested in it, by indentation. */
function list(lines, slugs) {
  const indent = (l) => l.match(/^\s*/)[0].length;
  const base = indent(lines.find((l) => l.trim()));
  const ordered = /^\s*\d+\./.test(lines[0]);
  const items = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    if (indent(l) <= base && /^\s*([-*+]|\d+\.)\s+/.test(l)) items.push({ text: l.replace(/^\s*([-*+]|\d+\.)\s+/, ""), sub: [] });
    else if (items.length) {
      if (indent(l) > base && /^\s*([-*+]|\d+\.)\s+/.test(l)) items[items.length - 1].sub.push(l);
      else if (items[items.length - 1].sub.length) items[items.length - 1].sub.push(l);
      else items[items.length - 1].text += " " + l.trim();
    }
  }
  const tag = ordered ? "ol" : "ul";
  return `<${tag}>${items.map((it) => `<li>${inline(it.text, slugs)}${it.sub.length ? list(it.sub, slugs) : ""}</li>`).join("")}</${tag}>`;
}

// ── Pages ──

function chrome() {
  const faq = fs.readFileSync(path.join(DOCS, "faq.html"), "utf8");
  const head = faq.slice(faq.indexOf('<link rel="preconnect"'), faq.indexOf("</head>")).replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\n?/, "");
  const nav = faq
    .slice(faq.indexOf('<a href="#main" class="skip">'), faq.indexOf("</nav>") + 6)
    .replace(/ aria-current="page"/g, "")
    .replace('href="/help" class="nav-link"', 'href="/help" class="nav-link" aria-current="page"')
    .replace('href="/help" class="mob-link"', 'href="/help" class="mob-link" aria-current="page"');
  const cta = faq.slice(faq.lastIndexOf('<section class="sec" style="padding-top:0">'), faq.indexOf("</main>"));
  const footer = faq.slice(faq.indexOf("<!-- FOOTER -->"));
  return { head, nav, cta, footer };
}

function page({ title, description, url, schema, body }, c) {
  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<link rel="icon" href="/favicon.png" type="image/png">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="article">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/play/icon-512.png">
<meta name="twitter:card" content="summary">
<meta name="robots" content="index, follow">
${c.head}<script type="application/ld+json">${JSON.stringify(schema)}</script>
</head>
<body>
${c.nav}

<main id="main">
${body}
${c.cta}</main>

${c.footer}`;
}

const APP = { "@type": "SoftwareApplication", name: "Arth", operatingSystem: "Android", applicationCategory: "FinanceApplication", url: SITE, downloadUrl: PLAY };

function articlePage(a, slugs, groupOf, c) {
  const url = `${SITE}/help/${a.slug}`;
  const group = groupOf.get(a.slug) ?? "More";
  const questions = (a.phrasings ?? []).filter((q) => q.length > 8).slice(0, 8);
  const body = `<section class="page-hero">
  <div class="hero-glow" aria-hidden="true"></div>
  <div class="w">
    <div class="sec-lbl"><a href="/help">Help</a> · ${esc(group)}</div>
    <h1>${esc(a.title)}</h1>
    <p>${inline(a.summary ?? "", slugs)}</p>
  </div>
</section>

<section class="sec" style="padding-top:8px">
  <div class="w">
    <article class="doc">
${markdown(a.body_md, slugs)}
${questions.length ? `<h2 id="questions-this-answers">Questions this answers</h2>\n<ul class="doc-q">${questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>` : ""}
<p class="doc-back"><a href="/help">All help articles</a> · <a href="/faq">FAQ</a> · <a href="/contact">Ask a question</a></p>
    </article>
  </div>
</section>
`;
  const schema = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "TechArticle", headline: a.title, description: a.summary, url, inLanguage: "en-IN", about: APP, author: { "@type": "Person", name: "Sourav Baid" }, keywords: (a.tags ?? []).join(", ") },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Arth", item: `${SITE}/` },
          { "@type": "ListItem", position: 2, name: "Help", item: `${SITE}/help` },
          { "@type": "ListItem", position: 3, name: a.title, item: url },
        ],
      },
    ],
  };
  return page({ title: `${a.title} · Arth help`, description: a.summary || a.title, url, schema, body }, c);
}

function indexPage(groups, c, slugs) {
  const body = `<section class="page-hero">
  <div class="hero-glow" aria-hidden="true"></div>
  <div class="w">
    <div class="sec-lbl reveal">Help</div>
    <h1 class="reveal reveal-d1">How Arth <span>works</span>.</h1>
    <p class="reveal reveal-d2">Every guide from inside the app: how Arth reads your bank SMS, keeps balances right, plans your year and keeps it all on your phone.</p>
  </div>
</section>

<section class="sec" style="padding-top:8px">
  <div class="w doc-idx">
${groups
  .map(
    ([name, list]) => `    <h2 class="faq-h">${esc(name)}</h2>
    <ul>${list.map((a) => `<li><a href="/help/${a.slug}">${esc(a.title)}</a><span>${inline(a.summary ?? "", slugs)}</span></li>`).join("")}</ul>`,
  )
  .join("\n")}
  </div>
</section>
`;
  const schema = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Arth help",
    url: `${SITE}/help`,
    about: APP,
    hasPart: groups.flatMap(([, list]) => list.map((a) => ({ "@type": "TechArticle", headline: a.title, url: `${SITE}/help/${a.slug}` }))),
  };
  return page({ title: "Help · Arth, the private SMS expense tracker", description: "Guides to every part of Arth: reading bank SMS, Catch Up, budgets, accounts, reconciliation, loans, goals, Hisaab, households and privacy.", url: `${SITE}/help`, schema, body }, c);
}

function llmsTxt(groups) {
  return `# Arth

> ${TAGLINE}. A free Android app (iPhone in testing) that reads the bank, card and UPI transaction SMS you already get, on your phone, and keeps accounts, budgets, loans, goals and net worth up to date. No bank login, no sign-up, no ads; data stays on the phone. Made by Sourav Baid. Not the same as other apps or companies named Arth (loan, payment or finance-learning apps).

Key facts:
- Platform: Android, on Google Play (${PLAY}). iPhone version built and in testing.
- Price: free, no ads, no account to create.
- How it tracks spending: reads transaction SMS from banks, card issuers, UPI apps and EPFO on the phone; personal chats and OTPs are skipped; nothing is uploaded. Optional: forwarded bank emails via the user's own Gmail, payment screenshots, voice, manual entry, Excel import.
- Covers: savings accounts, credit cards, UPI, wallets, fixed deposits, loans (with prepayment planning), EPF, NPS, PPF, demat holdings (Zerodha Kite, Angel One, Upstox, Dhan, ZebPay, read-only, with the user's own keys).
- Planning: monthly budgets with month-end projection, yearly plan for the Indian financial year (April to March), goals and life milestones, salary calculator, cash-flow simulator, net worth and balance sheet, Year in Review.
- Money with people: Hisaab (a family ledger for money lent and borrowed, with splits) and Households (share spending with a partner or family, end-to-end encrypted).
- Privacy: local-first; no analytics or tracking; app lock; encrypted Vault; encrypted backups the user keeps. Households sync through an end-to-end encrypted relay that stores only sealed data.
- Not financial advice.

## Main pages

- [Home](${SITE}/): what Arth is and who it's for
- [Features](${SITE}/features): everything Arth does
- [FAQ](${SITE}/faq): free?, where data lives, why SMS permission, supported banks, backups
- [What's new](${SITE}/whats-new): every release
- [Blog](${SITE}/blog): why Arth works the way it does, and notes on Indian money
- [Help](${SITE}/help): every in-app guide, as web pages
- [Privacy policy and terms](${SITE}/legal)
- [Get Arth on Google Play](${PLAY})

${groups.map(([name, list]) => `## Help: ${name}\n\n${list.map((a) => `- [${a.title}](${SITE}/help/${a.slug}): ${a.summary ?? ""}`).join("\n")}`).join("\n\n")}

## Optional

- [All help articles in one file](${SITE}/llms-full.txt)
`;
}

function llmsFull(groups) {
  const parts = [`# Arth help, in full\n\n${TAGLINE}. Every in-app help article, as markdown. Source: ${SITE}/help\n`];
  for (const [name, list] of groups) {
    for (const a of list) parts.push(`\n---\n\n# ${a.title}\n\nSection: ${name} · ${SITE}/help/${a.slug}\n\n${a.summary ?? ""}\n\n${a.body_md.trim()}\n`);
  }
  return parts.join("");
}

const STATIC_PAGES = [
  ["/", "weekly", "1.0"],
  ["/features", "weekly", "0.9"],
  ["/help", "weekly", "0.8"],
  ["/whats-new", "weekly", "0.7"],
  ["/faq", "monthly", "0.7"],
  ["/gmail-filters", "monthly", "0.5"],
  ["/legal", "monthly", "0.4"],
  ["/contact", "yearly", "0.4"],
];

/** The blog, hand-written in docs/blog/. Add each new post here (and to docs/blog/index.html). */
const BLOG_PAGES = [
  ["/blog", "weekly", "0.7"],
  ["/blog/why-arth", "monthly", "0.6"],
];

function sitemap(articles) {
  const url = ([loc, freq, pri]) => `  <url><loc>${SITE}${loc}</loc><changefreq>${freq}</changefreq><priority>${pri}</priority></url>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...STATIC_PAGES, ...BLOG_PAGES, ...articles.map((a) => [`/help/${a.slug}`, "monthly", "0.6"])].map(url).join("\n")}
</urlset>
`;
}

function main() {
  const index = JSON.parse(fs.readFileSync(path.join(ROOT, "assets", "docs", "index.json"), "utf8"));
  const articles = index.entries;
  const bySlug = new Map(articles.map((a) => [a.slug, a]));
  const slugs = new Set(bySlug.keys());
  const groupOf = new Map();
  const groups = [];
  for (const [name, list] of GROUPS) {
    const found = list.filter((s) => bySlug.has(s)).map((s) => bySlug.get(s));
    found.forEach((a) => groupOf.set(a.slug, name));
    if (found.length) groups.push([name, found]);
  }
  const rest = articles.filter((a) => !groupOf.has(a.slug)).sort((a, b) => a.title.localeCompare(b.title));
  if (rest.length) groups.push(["More", rest]);

  const c = chrome();
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  for (const a of articles) fs.writeFileSync(path.join(OUT, `${a.slug}.html`), articlePage(a, slugs, groupOf, c));
  fs.writeFileSync(path.join(OUT, "index.html"), indexPage(groups, c, slugs));
  fs.writeFileSync(path.join(DOCS, "llms.txt"), llmsTxt(groups));
  fs.writeFileSync(path.join(DOCS, "llms-full.txt"), llmsFull(groups));
  fs.writeFileSync(path.join(DOCS, "sitemap.xml"), sitemap(articles));
  console.log(`[help-site] wrote ${articles.length} help pages, the help list, llms.txt, llms-full.txt and sitemap.xml`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
