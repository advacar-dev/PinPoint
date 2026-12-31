import { Inter, JetBrains_Mono } from "next/font/google";

// The app's typefaces (design-bible §9), self-hosted by next/font so every
// device renders the same text as the Figma library. `globals.css` maps the
// variables to `font-sans` (the page default) and `font-mono`.
export const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});
