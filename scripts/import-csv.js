import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase } from '../src/db.js';
import { importCustomersFromCsvText } from '../src/csv.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

export function importLeadsCsv({
  csvPath,
  dbPath = path.join(ROOT_DIR, 'data', 'crm.db'),
  neededProduct = 'IPS GAS',
  contactType = 'ZEP客户',
}) {
  const csvContent = fs.readFileSync(csvPath, 'utf8');
  const store = initDatabase(dbPath);
  try {
    return importCustomersFromCsvText(store, csvContent, { neededProduct, contactType });
  } finally {
    store.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const csvPath = process.argv[2];
  const neededProduct = process.argv[3] || 'IPS GAS';
  const contactType = process.argv[4] || 'ZEP客户';
  if (!csvPath) {
    console.error('Usage: node scripts/import-csv.js <csvPath> [neededProduct] [contactType]');
    process.exit(1);
  }
  const res = importLeadsCsv({ csvPath, neededProduct, contactType });
  console.log(
    JSON.stringify(
      {
        total: res.total,
        insertedCount: res.inserted.length,
        skippedCount: res.skipped.length,
        skipped: res.skipped,
      },
      null,
      2
    )
  );
}
