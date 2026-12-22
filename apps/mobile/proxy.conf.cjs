const port = Number(process.env.MYWORDS_CHATGPT_PORT ?? '4319');

module.exports = {
  '/api/chatgpt/**': {
    target: 'http://127.0.0.1:' + port,
    changeOrigin: true,
  },
};
