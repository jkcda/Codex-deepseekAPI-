require('dotenv').config();

const config = {
  deepseek: {
    apiKey: process.env.DEEPSEEK_API_KEY,
    baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
  },
  port: parseInt(process.env.PORT, 10) || 3000,
  bridgeModel: process.env.BRIDGE_MODEL || 'deepseek-chat',
};

if (!config.deepseek.apiKey || config.deepseek.apiKey === 'sk-your-deepseek-api-key-here') {
  console.error(
    'ERROR: DEEPSEEK_API_KEY is not set.\n' +
    'Create a .env file with your key:\n' +
    '  DEEPSEEK_API_KEY=sk-your-actual-key\n' +
    'Or set it as an environment variable.'
  );
  process.exit(1);
}

module.exports = config;
