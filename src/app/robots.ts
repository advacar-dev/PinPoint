import type { MetadataRoute } from "next";

/**
 * AI-training, AI-search and SEO crawlers that render many pages here and send
 * no visitors. Search engines are left off, so search results keep working.
 */
const BLOCKED_CRAWLERS = [
  "meta-webindexer",
  "meta-externalagent",
  "Amazonbot",
  "Bytespider",
  "ClaudeBot",
  "ExaSearchBot",
  "SemrushBot",
  "SERankingBacklinksBot",
];

/**
 * Fetchers that build the preview card for a link someone shared. They read one
 * page per share, so they may open any link, filtered lists included. A crawler
 * named here ignores the `*` group.
 */
const LINK_PREVIEW_FETCHERS = [
  "Discordbot",
  "facebookexternalhit",
  "Slackbot-LinkExpanding",
  "TelegramBot",
  "Twitterbot",
  "WhatsApp",
];

/**
 * Crawler rules, served at /robots.txt. The proxy matcher in src/proxy.ts skips
 * this path; without that, crawlers get the login redirect instead of rules.
 *
 * This only stops crawlers that choose to obey it. It is not access control.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: BLOCKED_CRAWLERS, disallow: "/" },
      { userAgent: LINK_PREVIEW_FETCHERS, allow: "/" },
      {
        userAgent: "*",
        // The longest matching rule wins, so these survive the query-string
        // rule below: Next adds a query to its assets and to the preview image.
        allow: ["/_next/", "/opengraph-image"],
        disallow: [
          "/api/",
          "/auth/",
          "/choose-password",
          "/forgot-password",
          "/login",
          // Each one opened spends part of a daily limit (repair-documents 4.2).
          "/m/*/documents/",
          "/report",
          "/reset-password",
          "/signup",
          // Filtered and sorted lists: endless variations of pages that are
          // already reachable without a query.
          "/*?",
        ],
      },
    ],
  };
}
