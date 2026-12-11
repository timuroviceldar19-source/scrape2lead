// Готовит каталог статики для отдельного Cloudflare Pages проекта f3-b24-suppliers:
// кладёт suppliers.html и suppliers.json в _data/ (прямой доступ к /_data/* закрыт функцией).
//   npx tsx scripts/b24-suppliers-deploy-dir.mts exports/sales-pult infra/b24-suppliers/dist

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function prepareB24SuppliersDeployDir(
  srcDir = "exports/sales-pult",
  outDir = "infra/b24-suppliers/dist"
): boolean {
  const htmlSrc = path.join(srcDir, "suppliers.html");
  const jsonSrc = path.join(srcDir, "suppliers.json");
  if (!fs.existsSync(htmlSrc) || !fs.existsSync(jsonSrc)) {
    console.warn("[B24 Поставщики] Нет suppliers.html или suppliers.json — пропуск подготовки деплоя");
    return false;
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  const dataDir = path.join(outDir, "_data");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(htmlSrc, path.join(dataDir, "suppliers.html"));
  fs.copyFileSync(jsonSrc, path.join(dataDir, "suppliers.json"));
  console.log(`[B24 Поставщики] Статика подготовлена: ${dataDir}`);
  return true;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [srcDir, outDir] = process.argv.slice(2);
  prepareB24SuppliersDeployDir(srcDir, outDir);
}
