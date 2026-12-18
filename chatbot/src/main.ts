/** The chatbot container's entry point. Chat is off (404 on /chat/*) when no system token is set. */
import { buildChatbot } from './app.ts';
import { ChatbotConfigError, chatbotConfig } from './config.ts';

if (import.meta.main) {
  let config: ReturnType<typeof chatbotConfig>;
  try {
    config = chatbotConfig();
  } catch (error) {
    // Names only, never values.
    console.error(
      error instanceof ChatbotConfigError ? error.message : 'Invalid chatbot configuration',
    );
    process.exit(1);
  }
  const bot = buildChatbot(config);
  await bot.publicApp.listen({ host: '0.0.0.0', port: config.port });
  await bot.privateApp.listen({ host: '0.0.0.0', port: config.privatePort });
  const shutdown = async () => {
    const cap = setTimeout(() => process.exit(1), 10_000);
    cap.unref();
    try {
      await bot.stop();
      process.exit(0);
    } catch {
      process.exit(1);
    }
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
}
