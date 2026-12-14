// Exact hosts shared by message extraction and the popup's privacy notice.
export const MESSAGE_HOSTS = {
  discord: ['discord.com', 'ptb.discord.com', 'canary.discord.com'],
  chatgpt: ['chatgpt.com', 'chat.openai.com'],
  claude: ['claude.ai'],
  gemini: ['gemini.google.com'],
  gmail: ['mail.google.com'],
  outlook: ['outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'],
  protonmail: ['mail.proton.me', 'mail.protonmail.com'],
};

const hosts = new Set(Object.values(MESSAGE_HOSTS).flat());
export const isMessageHost = (host) => hosts.has(host);
