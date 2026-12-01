const handler = require('./api/auth.js');

const req = {
  method: 'POST',
  query: { action: 'login' },
  headers: { 
    'user-agent': 'test',
    'x-forwarded-for': '127.0.0.1'
  },
  body: JSON.stringify({ 
    email: 'info@rockwelltaxdigital.com', 
    password: 'YourPasswordHere'  // Replace with actual password
  })
};

const res = {
  headers: {},
  setHeader: function(k,v) { 
    this.headers[k] = v;
    console.log(`Header: ${k} = ${Array.isArray(v) ? v.join(', ') : v}`);
  },
  getHeader: function(k) {
    return this.headers[k];
  },
  status: function(code) { 
    return { 
      json: (data) => { 
        console.log('Status:', code); 
        console.log('Response:', JSON.stringify(data, null, 2));
        process.exit(code === 200 ? 0 : 1);
      }, 
      end: () => { 
        console.log('Status:', code); 
        process.exit(0);
      }
    };
  }
};

handler(req, res).catch(e => {
  console.error('Handler error:', e.message, e.stack);
  process.exit(1);
});
