const bcrypt = require('bcryptjs');
const db = require('./server/db');
const [phone, pw] = process.argv.slice(2);

if (!phone || !pw) {
  console.log('Usage: node make-admin.js +255XXXXXXXXX YourPassword');
  process.exit(1);
}

const h = bcrypt.hashSync(pw, 10);
const u = db.prepare('SELECT id FROM users WHERE phone=?').get(phone);

if (u) {
  db.prepare("UPDATE users SET role='admin',password_hash=? WHERE id=?").run(h, u.id);
} else {
  db.prepare("INSERT INTO users(phone,name,role,password_hash) VALUES(?,?,?,?)").run(phone, 'Admin', 'admin', h);
}

console.log('Admin ready:', phone);
