// A backend that answers late: everything is passed to the real one on 3000, and the ANSWER is
// held back for DELAY ms. Requests still arrive on time, which is the point: the backend does
// its work, and the terminal does not hear about it in time.
const http = require('http');
const delay = Number(process.env.DELAY || 8000);
http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port: 3000, path: req.url, method: req.method, headers: req.headers }, (r) => {
    const chunks = [];
    r.on('data', (c) => chunks.push(c));
    r.on('end', () => setTimeout(() => { res.writeHead(r.statusCode, r.headers); res.end(Buffer.concat(chunks)); }, req.url.includes('/sales/') && req.method === 'PUT' ? delay : 0));
  });
  up.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(up);
}).listen(3001, () => console.log(`slow proxy on 3001, sales answered ${delay} ms late`));
