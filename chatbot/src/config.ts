/** The chatbot's settings, all from the environment (infrastructure specification; SD8). */
export interface ChatbotConfig {
  apiUrl: string;
  /** Unset means chat is off: the chatbot answers 404 on /chat/* except /chat/health. */
  systemToken: string | undefined;
  port: number;
  privatePort: number;
  slackApiUrl: string;
  teamsLoginUrl: string;
  /** Test and load harnesses only: allows http and stand-in hosts (refused in production). */
  allowTestHosts: boolean;
  production: boolean;
}

export class ChatbotConfigError extends Error {}

export function chatbotConfig(env: NodeJS.ProcessEnv = process.env): ChatbotConfig {
  const production = env.NODE_ENV === 'production';
  const allowTestHosts = ['1', 'true'].includes(env.CHAT_ALLOW_TEST_HOSTS ?? '');
  if (production && allowTestHosts)
    throw new ChatbotConfigError('CHAT_ALLOW_TEST_HOSTS is refused when NODE_ENV=production');
  return {
    apiUrl: (env.API_INTERNAL_URL || 'http://api:3000').replace(/\/$/, ''),
    systemToken: env.SYSTEM_TOKEN_CHATBOT || undefined,
    port: Number(env.PORT || 3100),
    privatePort: Number(env.PRIVATE_PORT || 3101),
    slackApiUrl: (env.SLACK_API_URL || 'https://slack.com/api').replace(/\/$/, ''),
    teamsLoginUrl: (env.MICROSOFT_LOGIN_URL || 'https://login.microsoftonline.com').replace(
      /\/$/,
      '',
    ),
    allowTestHosts,
    production,
  };
}
