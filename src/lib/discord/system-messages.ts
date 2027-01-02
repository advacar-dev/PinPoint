export function formatDiscordWelcomeMessage(siteUrl: string): string {
  return [
    "**Discord notifications are on**",
    "You’ll receive assignments, mentions, and activity on machines and issues you own or watch. Notifications about your own actions are muted by default.",
    "",
    `[Review notification settings](${siteUrl}/settings/notifications)`,
  ].join("\n");
}
