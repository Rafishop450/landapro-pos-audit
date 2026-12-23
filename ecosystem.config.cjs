module.exports = {
  apps: [
    {
      name: 'landapro-pos',
      script: 'server.js',
      node_args: '--no-warnings',
      env: {
        NODE_ENV: 'production',
        PORT: 4550,
        DATA_DIR: './data',
        SHOP_PASSWORD: ''
      }
    }
  ]
};
