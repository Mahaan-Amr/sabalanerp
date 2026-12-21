module.exports = {
  name: 'modules',
  setup(b) {
    b.onLoad({ filter: /\.module\.css$/ }, ({ path }) => {
      const css = require('node:fs').readFileSync(path, 'utf8');
      return {
        loader: 'js',
        contents: `const style=document.createElement('style');style.textContent=${JSON.stringify(css)};document.head.append(style);export default new Proxy({},{get:(_,k)=>k})`,
      };
    });
  },
};
