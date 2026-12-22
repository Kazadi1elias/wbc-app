// Copies ../firestore.rules into this folder (the emulator only reads rules inside its project folder)
// and fills in a test founder email, so the setup rules can be checked.
import fs from 'node:fs';
const rules=fs.readFileSync(new URL('../firestore.rules',import.meta.url),'utf8');
if(!rules.includes("'REPLACE_WITH_FOUNDER_EMAIL'")&&!/function founder\(\) \{ return '[^']+'; \}/.test(rules))throw new Error('founder() line not found in firestore.rules');
fs.writeFileSync(new URL('./firestore.rules',import.meta.url),rules.replace(/function founder\(\) \{ return '[^']+'; \}/,"function founder() { return 'kz@x.com'; }"));
console.log('rules prepared for testing (founder = kz@x.com)');
