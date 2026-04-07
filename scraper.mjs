import puppeteer from 'puppeteer-core';
import fs from 'fs/promises';
import path from 'path';

// ============================================================
// CONFIG
// ============================================================
const CONFIG = {
  baseUrl: 'https://www.drinksupermarket.com',
  chromeDebugUrl: 'http://127.0.0.1:9222',
  crawlDelay: 6000,
  outputDir: './output',
  debug: true,
  categoryUrls: [
      // '/red-wine'
    // '/fine-wines'
    // "/rose-wine"
    // "/premium-wines"
    "/dessert-wine"

  ],
};

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class Logger {
  static info(msg)    { console.log(`[INFO]  ${new Date().toISOString()} — ${msg}`); }
  static warn(msg)    { console.warn(`[WARN]  ${new Date().toISOString()} — ${msg}`); }
  static error(msg)   { console.error(`[ERROR] ${new Date().toISOString()} — ${msg}`); }
  static success(msg) { console.log(`[OK]    ${new Date().toISOString()} — ${msg}`); }
  static debug(msg)   { if (CONFIG.debug) console.log(`[DEBUG] ${new Date().toISOString()} — ${msg}`); }
}

// ============================================================
// CSV - Dynamic columns
// ============================================================
const FIXED_HEADERS = [
  'SKU',
  'Product Name',
  'Product Description',
  'Price (GBP)',
  'Price Excl. Tax',
  'Price per 100ml',
  'Bulk Deal',
  'Alcohol Units',
  'Stock Status',
  'Brand',
  'Product URL',
  'Image URL',
  'Category',
];

// Attributes to exclude from dynamic columns
const EXCLUDED_ATTRIBUTES = [
  'price was',
  'sku',
  'name',
  'description',
  'price',
  'stock',
  'brand',
  'url',
  'image',
];

function escapeCSV(value) {
  if (value === null || value === undefined) return '';
  const str = String(value).replace(/"/g, '""').replace(/\n/g, ' ').replace(/\r/g, '');
  return `"${str}"`;
}

class DynamicCSVFile {
  constructor(filePath) {
    this.filePath = filePath;
    this.allColumns = new Set(FIXED_HEADERS);
    this.rows = [];
  }

  addProduct(product) {
    // Collect all attribute keys (excluding fixed and excluded ones)
    if (product.dynamicAttributes) {
      Object.keys(product.dynamicAttributes).forEach(key => {
        const keyLower = key.toLowerCase();
        const isExcluded = EXCLUDED_ATTRIBUTES.some(excl => keyLower.includes(excl));
        if (!isExcluded) {
          this.allColumns.add(key);
        }
      });
    }
    
    // Store the product for later writing
    this.rows.push(product);
  }

  async writeAll() {
    const headers = Array.from(this.allColumns);
    const lines = [headers.join(',')];

    this.rows.forEach(product => {
      const row = headers.map(header => {
        // Fixed fields
        if (header === 'SKU') return escapeCSV(product.sku);
        if (header === 'Product Name') return escapeCSV(product.name);
        if (header === 'Product Description') return escapeCSV(product.description);
        if (header === 'Price (GBP)') return escapeCSV(product.price);
        if (header === 'Price Excl. Tax') return escapeCSV(product.priceExclTax);
        if (header === 'Price per 100ml') return escapeCSV(product.pricePer100ml);
        if (header === 'Bulk Deal') return escapeCSV(product.bulkDeal);
        if (header === 'Alcohol Units') return escapeCSV(product.alcoholUnits);
        if (header === 'Stock Status') return escapeCSV(product.stockStatus);
        if (header === 'Brand') return escapeCSV(product.brand);
        if (header === 'Product URL') return escapeCSV(product.url);
        if (header === 'Image URL') return escapeCSV(product.imageUrl);
        if (header === 'Category') return escapeCSV(product.category);
        
        // Dynamic attributes
        return escapeCSV(product.dynamicAttributes?.[header]);
      });
      lines.push(row.join(','));
    });

    await fs.writeFile(this.filePath, lines.join('\n') + '\n', 'utf-8');
    Logger.debug(`  Written ${this.rows.length} products with ${headers.length} columns`);
  }
}

// ============================================================
// SCRAPER
// ============================================================
class ProductScraper {
  constructor(config) {
    this.config = config;
    this.browser = null;
    this.page = null;
    this.visitedUrls = new Set();
    this.startTime = Date.now();
    this.totalScraped = 0;
    this.mainCSV = null;
    this.categoryCSVs = {};
  }

  async init() {
    Logger.info('Connecting to Chrome...');
    try {
      const res = await fetch(`${this.config.chromeDebugUrl}/json/version`);
      const data = await res.json();
      this.browser = await puppeteer.connect({
        browserWSEndpoint: data.webSocketDebuggerUrl,
        defaultViewport: null,
      });
      this.page = await this.browser.newPage();
      await this.page.setViewport({ width: 1366, height: 768 });

      await fs.mkdir(this.config.outputDir, { recursive: true });
      await fs.mkdir(path.join(this.config.outputDir, 'debug'), { recursive: true });
      await fs.mkdir(path.join(this.config.outputDir, 'by_category'), { recursive: true });

      this.mainCSV = new DynamicCSVFile(path.join(this.config.outputDir, 'all_products.csv'));
      this.categoryCSVs = {};

      Logger.success('Connected. Dynamic CSV ready.');
    } catch (err) {
      Logger.error(`Cannot connect: ${err.message}`);
      Logger.error('Run Chrome with: --remote-debugging-port=9222');
      process.exit(1);
    }
  }

  async getCategoryCSV(categoryName) {
    if (!this.categoryCSVs[categoryName]) {
      const safeName = categoryName.replace(/\s+/g, '_').replace(/[^a-z0-9_]/gi, '');
      const csvPath = path.join(this.config.outputDir, 'by_category', `${safeName}.csv`);
      this.categoryCSVs[categoryName] = new DynamicCSVFile(csvPath);
    }
    return this.categoryCSVs[categoryName];
  }

  async navigateTo(url) {
    try {
      await this.page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
      await delay(3000);
      const title = await this.page.title();
      if (title.toLowerCase().includes('just a moment')) {
        Logger.warn('Cloudflare! Waiting 20s...');
        await delay(20000);
        const t2 = await this.page.title();
        if (t2.toLowerCase().includes('just a moment')) return false;
      }
      return true;
    } catch (err) {
      Logger.warn(`Nav failed: ${err.message}`);
      return false;
    }
  }

  async saveDebug(label) {
    if (!this.config.debug) return;
    const safe = label.replace(/[^a-z0-9]/gi, '_');
    try {
      await this.page.screenshot({
        path: path.join(this.config.outputDir, 'debug', `${safe}.png`),
        fullPage: false,
      });
      const html = await this.page.content();
      await fs.writeFile(
        path.join(this.config.outputDir, 'debug', `${safe}.html`), html, 'utf-8'
      );
    } catch (e) {}
  }

  elapsed() {
    const ms = Date.now() - this.startTime;
    const hrs = Math.floor(ms / 3600000);
    const mins = Math.floor((ms % 3600000) / 60000);
    const secs = Math.floor((ms % 60000) / 1000);
    if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
    return `${mins}m ${secs}s`;
  }

  // --------------------------------------------------------
  // Scroll category to load all products
  // --------------------------------------------------------
  async scrollUntilAllLoaded() {
    Logger.info('  📜 Scrolling to load ALL products (infinite scroll)...');

    let previousCount = 0;
    let stableCount = 0;
    let iteration = 0;

    while (true) {
      // Scroll down smoothly (not too fast for infinite scroll)
      await this.page.evaluate(() => {
        window.scrollBy({
          top: window.innerHeight * 0.8,
          behavior: 'smooth'
        });
      });
      
      // Wait for lazy load to trigger
      await delay(2000);
      
      const count = await this.page.evaluate(() =>
        document.querySelectorAll('li.product-item, li.item.product, .product-item').length
      );
      iteration++;

      if (count > previousCount) {
        Logger.debug(`  Scroll #${iteration}: ${count} products (+${count - previousCount})`);
        previousCount = count;
        stableCount = 0;
      } else {
        stableCount++;
      }

      // Check if we've reached the bottom
      const isAtBottom = await this.page.evaluate(() => {
        return (window.innerHeight + window.scrollY) >= document.body.scrollHeight - 100;
      });

      // If at bottom and count hasn't changed for 5 iterations, we're done
      if (isAtBottom && stableCount >= 5) {
        Logger.debug(`  At bottom, count stable for ${stableCount} iterations`);
        
        // One final aggressive scroll to be sure
        Logger.debug(`  Final check: scrolling to absolute bottom...`);
        await this.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await delay(5000);
        
        const finalCount = await this.page.evaluate(() =>
          document.querySelectorAll('li.product-item, li.item.product, .product-item').length
        );
        
        if (finalCount > previousCount) {
          Logger.debug(`  Found ${finalCount - previousCount} more products!`);
          previousCount = finalCount;
          stableCount = 0;
          continue;
        }
        
        Logger.success(`  Scroll done. ${previousCount} products loaded.`);
        break;
      }

      // Safety: max iterations
      if (iteration >= 1000) {
        Logger.warn(`  Max iterations reached. ${previousCount} products.`);
        break;
      }

      // If stuck (not at bottom but no new products), try aggressive scroll
      if (stableCount >= 8 && !isAtBottom) {
        Logger.debug(`  Stuck at ${previousCount} products, trying aggressive scroll...`);
        await this.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await delay(6000);
        stableCount = 0;
      }
    }

    await this.page.evaluate(() => window.scrollTo(0, 0));
    await delay(1000);

    return await this.page.evaluate(() =>
      document.querySelectorAll('li.product-item, li.item.product, .product-item').length
    );
  }

  // --------------------------------------------------------
  // Collect product URLs from category page
  // --------------------------------------------------------
  async collectProductURLs(categoryName) {
    return await this.page.evaluate((catName) => {
      const items = [];
      const seen = new Set();

      // Use broader selector to include out-of-stock products
      document.querySelectorAll('li.product-item, li.item.product, .product-item').forEach((card) => {
        try {
          const productId = card.getAttribute('data-product-id') || 
                           card.querySelector('[data-product-id]')?.getAttribute('data-product-id') ||
                           'no-id';

          let container = card;

          const allLinks = Array.from(container.querySelectorAll('a[href]'))
            .filter((a) => {
              const text = a.textContent.trim();
              return text.length > 4 && !/^(add|buy|cart|basket|\+|-|\d+|out of stock)$/i.test(text);
            })
            .sort((a, b) => b.textContent.trim().length - a.textContent.trim().length);

          if (allLinks.length === 0) return;

          const name = allLinks[0].textContent.trim();
          const url = allLinks[0].href;
          if (!name || seen.has(url)) return;
          seen.add(url);

          items.push({ productId, name, url, category: catName });
        } catch (e) {}
      });

      return items;
    }, categoryName);
  }

  // --------------------------------------------------------
  // Dump ALL available data from first product page
  // --------------------------------------------------------
  async dumpFirstProductData() {
    const attrDump = await this.page.evaluate(() => {
      const result = {
        jsonLD: [],
        tables: [],
        dtdd: [],
        attrDivs: [],
        labelValuePairs: [],
        rawPatterns: {},
      };

      // JSON-LD
      document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
        try { result.jsonLD.push(JSON.parse(s.textContent)); } catch (e) {}
      });

      // Tables
      document.querySelectorAll('table tr').forEach((row) => {
        const cells = Array.from(row.querySelectorAll('th, td'))
          .map((c) => c.textContent.trim());
        if (cells.length >= 2) result.tables.push(cells);
      });

      // dt/dd
      document.querySelectorAll('dl').forEach((dl) => {
        const dts = dl.querySelectorAll('dt');
        const dds = dl.querySelectorAll('dd');
        dts.forEach((dt, i) => {
          if (dds[i]) {
            result.dtdd.push([dt.textContent.trim(), dds[i].textContent.trim()]);
          }
        });
      });

      // Attribute divs
      document.querySelectorAll(
        '[class*="attribute"], [class*="detail"], [class*="spec"], ' +
        '[class*="product-info"], [class*="additional"], [class*="feature"]'
      ).forEach((el) => {
        const text = el.textContent.trim().substring(0, 300);
        const cls = el.className?.toString()?.substring(0, 100);
        if (text.length > 3 && text.length < 300) {
          result.attrDivs.push({ class: cls, text });
        }
      });

      // Scan for "Key: Value" patterns
      const bodyLines = document.body.innerText.split('\n');
      bodyLines.forEach((line) => {
        const match = line.trim().match(/^([A-Za-z\s\/()%]{2,40}):\s*(.{1,200})$/);
        if (match) {
          result.labelValuePairs.push([match[1].trim(), match[2].trim()]);
        }
      });

      // Regex patterns
      const bodyText = document.body.innerText;
      result.rawPatterns = {
        abv: bodyText.match(/(\d+\.?\d*)\s*%\s*(ABV|vol|alcohol)/i)?.[0] || null,
        units: bodyText.match(/(\d+\.?\d*)\s*(?:alcohol\s*)?units/i)?.[0] || null,
        per100ml: bodyText.match(/£\d+\.\d{2}\s*per\s*100\s*ml/i)?.[0] || null,
        volume: bodyText.match(/(\d+)\s*(cl|ml|litre)/i)?.[0] || null,
        vegan: bodyText.match(/vegan\s*(?:friendly)?/i)?.[0] || null,
        country: bodyText.match(/(?:country|origin|made in)[:\s]*([\w\s]+)/i)?.[0] || null,
        closure: bodyText.match(/(?:closure|cap|cork|screw)[:\s]*([\w\s]+)/i)?.[0] || null,
        material: bodyText.match(/(?:glass|plastic|can|bottle|material)[:\s]*([\w\s]+)/i)?.[0] || null,
      };

      return result;
    });

    // Save full dump
    const dumpPath = path.join(this.config.outputDir, 'debug', 'full_attribute_dump.json');
    await fs.writeFile(dumpPath, JSON.stringify(attrDump, null, 2), 'utf-8');

    Logger.info(`\n📋 FULL ATTRIBUTE DUMP → ${dumpPath}`);
    Logger.info('── JSON-LD fields ──');
    if (attrDump.jsonLD[0]) {
      const ld = attrDump.jsonLD[0];
      Logger.debug(`  name: ${ld.name}`);
      Logger.debug(`  sku: ${ld.sku}`);
      Logger.debug(`  description: ${ld.description?.substring(0, 80)}...`);
      Logger.debug(`  price: ${ld.offers?.price}`);
      Logger.debug(`  currency: ${ld.offers?.priceCurrency}`);
      Logger.debug(`  availability: ${ld.offers?.availability}`);
      Logger.debug(`  brand: ${ld.brand?.name}`);
      Logger.debug(`  image: ${ld.image?.substring(0, 80)}`);
      Logger.debug(`  gtin13: ${ld.gtin13}`);
      Logger.debug(`  weight: ${ld.weight}`);
    }
    Logger.info('── Table rows ──');
    attrDump.tables.forEach(([k, ...v]) => Logger.debug(`  "${k}" = "${v.join(' | ')}"`));
    Logger.info('── DT/DD pairs ──');
    attrDump.dtdd.forEach(([k, v]) => Logger.debug(`  "${k}" = "${v}"`));
    Logger.info('── Label:Value pairs from text ──');
    attrDump.labelValuePairs.forEach(([k, v]) => Logger.debug(`  "${k}" = "${v}"`));
    Logger.info('── Regex patterns found ──');
    for (const [k, v] of Object.entries(attrDump.rawPatterns)) {
      if (v) Logger.debug(`  ${k}: "${v}"`);
    }
    Logger.info('');

    return attrDump;
  }

  // --------------------------------------------------------
  // Scrape one product page — JSON-LD + HTML + text
  // --------------------------------------------------------
  async scrapeProductPage(url, categoryName) {
    if (this.visitedUrls.has(url)) return null;
    this.visitedUrls.add(url);

    await delay(this.config.crawlDelay);
    const ok = await this.navigateTo(url);
    if (!ok) return null;

    // Dump everything on first product for debugging
    if (this.totalScraped === 0) {
      await this.saveDebug('first_product');
      await this.dumpFirstProductData();
    }

    const product = await this.page.evaluate(() => {
      // ════════════════════════════════════════
      // LAYER 1: JSON-LD structured data
      // ════════════════════════════════════════
      let jsonLD = null;
      document.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
        try {
          const data = JSON.parse(s.textContent);
          if (data['@type'] === 'Product') jsonLD = data;
        } catch (e) {}
      });

      // ════════════════════════════════════════
      // LAYER 2: HTML attribute extraction
      // ════════════════════════════════════════
      const attrs = {};

      // 2a: Table rows
      document.querySelectorAll('table tr').forEach((row) => {
        const cells = row.querySelectorAll('th, td');
        if (cells.length >= 2) {
          const key = cells[0].textContent.trim();
          const val = cells[cells.length - 1].textContent.trim();
          if (key && val && key !== val) {
            attrs[key.toLowerCase()] = val;
          }
        }
      });

      // 2b: DT/DD pairs
      document.querySelectorAll('dl').forEach((dl) => {
        const dts = dl.querySelectorAll('dt');
        const dds = dl.querySelectorAll('dd');
        dts.forEach((dt, i) => {
          if (dds[i]) {
            attrs[dt.textContent.trim().toLowerCase()] = dds[i].textContent.trim();
          }
        });
      });

      // 2c: Div pairs (Hyva theme)
      document.querySelectorAll(
        '[class*="attribute"], [class*="detail"], [class*="spec"], ' +
        '[class*="product-info"], [class*="additional"], [class*="feature"]'
      ).forEach((el) => {
        const children = el.children;
        if (children.length === 2) {
          const key = children[0].textContent.trim().replace(/:$/, '');
          const val = children[1].textContent.trim();
          if (key.length > 1 && key.length < 40 && val.length > 0) {
            attrs[key.toLowerCase()] = val;
          }
        }
        // Also try "Key: Value" in text
        const match = el.textContent.trim().match(/^([A-Za-z\s\/()%]{2,35}):\s*(.+)$/);
        if (match) {
          attrs[match[1].trim().toLowerCase()] = match[2].trim();
        }
      });

      // 2d: Scan all text lines for "Label: Value"
      const bodyText = document.body.innerText;
      bodyText.split('\n').forEach((line) => {
        const match = line.trim().match(/^([A-Za-z\s\/()%]{2,40}):\s*(.{1,200})$/);
        if (match) {
          const key = match[1].trim().toLowerCase();
          // Don't overwrite existing values
          if (!attrs[key]) attrs[key] = match[2].trim();
        }
      });

      // ════════════════════════════════════════
      // LAYER 3: Regex fallbacks from body text
      // ════════════════════════════════════════

      // Helper to find attribute by multiple possible key names
      const findAttr = (...keys) => {
        for (const key of keys) {
          const lk = key.toLowerCase();
          if (attrs[lk]) return attrs[lk];
          for (const [k, v] of Object.entries(attrs)) {
            if (k.includes(lk) || lk.includes(k)) return v;
          }
        }
        return null;
      };

      // Helper for DOM text
      const getText = (...sels) => {
        for (const sel of sels) {
          const el = document.querySelector(sel);
          if (el?.textContent?.trim()) return el.textContent.trim();
        }
        return null;
      };

      const getMeta = (name) =>
        document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content || null;

      // ──── NAME ────
      const name = jsonLD?.name ||
        getText('h1 span.base', 'h1.page-title span', 'h1.page-title', 'h1 span', 'h1') ||
        getMeta('og:title');

      // ──── DESCRIPTION ────
      const description = jsonLD?.description ||
        getText(
          '.product.attribute.description .value',
          '#description .value',
          '[itemprop="description"]',
          '[class*="description"] .value'
        ) || getMeta('og:description') || getMeta('description');

      // ──── SKU ────
      const sku = jsonLD?.sku || jsonLD?.productID ||
        getText('.product.attribute.sku .value', '.sku .value') ||
        findAttr('sku') || null;

      // ──── PRICES ────
      let priceInclTax = jsonLD?.offers?.price || null;
      let priceExclTax = null;

      // Find all prices on page
      const priceEls = document.querySelectorAll('span.price, .price');
      const allPrices = [];
      priceEls.forEach((el) => {
        const m = el.textContent.trim().match(/£(\d+\.\d{2})/);
        if (m) {
          const isOld = !!(
            el.closest('.old-price') || el.closest('[class*="old"]') ||
            el.closest('[class*="was"]') || el.closest('del') || el.closest('s')
          );
          const isExcl = !!(
            el.closest('[class*="excl"]') || el.closest('[class*="ex-tax"]') ||
            el.closest('[class*="excluding"]')
          );
          allPrices.push({ value: parseFloat(m[1]), isOld, isExcl });
        }
      });

      // Find excl tax price
      const exclPrices = allPrices.filter((p) => p.isExcl);
      if (exclPrices.length > 0) {
        priceExclTax = exclPrices[0].value;
      }

      // If we have incl tax from JSON-LD and multiple prices, find excl tax
      if (priceInclTax && !priceExclTax) {
        const others = allPrices
          .filter((p) => !p.isOld && Math.abs(p.value - priceInclTax) > 0.01)
          .map((p) => p.value);
        if (others.length > 0) {
          priceExclTax = Math.min(...others);
        }
      }

      // If no JSON-LD price, get from DOM
      if (!priceInclTax && allPrices.length > 0) {
        const currentPrices = allPrices.filter((p) => !p.isOld);
        if (currentPrices.length > 0) {
          priceInclTax = currentPrices[0].value;
        } else {
          priceInclTax = allPrices[0].value;
        }
      }

      // ──── PRICE PER 100ML ────
      let pricePer100ml = null;
      const per100mlMatch = bodyText.match(/£(\d+\.\d{2})\s*per\s*100\s*ml/i);
      if (per100mlMatch) {
        pricePer100ml = per100mlMatch[1];
      } else {
        pricePer100ml = findAttr('price per 100ml', 'per 100ml');
      }

      // ──── BULK DEAL ────
      let bulkDeal = null;
      const bulkMatch =
        bodyText.match(/(buy\s*\d+.*?(?:save|for)\s*£?\d+[.\d]*)/i) ||
        bodyText.match(/(case\s*(?:of\s*)?\d+.*?£\d+[.\d]*)/i) ||
        bodyText.match(/(save\s*£?\d+[.\d]*\s*(?:when|on|per).*)/i);
      if (bulkMatch) {
        bulkDeal = bulkMatch[1].trim();
      } else {
        bulkDeal = findAttr('bulk deal', 'multi-buy', 'case deal', 'bulk', 'multibuy');
      }

      // ──── ALCOHOL UNITS ────
      let alcoholUnits = null;
      // Try to match full format: "24.375 units of alcohol per 1,875ml"
      const unitsFullMatch = bodyText.match(/(\d+[.,]?\d*)\s*units?\s*of\s*alcohol\s*per\s*(\d+[.,]?\d*\s*ml)/i);
      if (unitsFullMatch) {
        alcoholUnits = `${unitsFullMatch[1]} units of alcohol per ${unitsFullMatch[2]}`;
      } else {
        // Try simpler patterns
        const unitsMatch =
          bodyText.match(/(\d+\.?\d*)\s*(?:alcohol\s*)?units/i) ||
          bodyText.match(/units[:\s]*(\d+\.?\d*)/i);
        if (unitsMatch) {
          alcoholUnits = (unitsMatch[1] || unitsMatch[0]).replace(/[^0-9.]/g, '').trim();
        } else {
          // Look for "Alcohol Units per XXXml" pattern in attributes
          const unitsPerMatch = bodyText.match(/alcohol\s*units\s*per\s*(\d+)\s*ml[:\s]*(\d+\.?\d*)/i);
          if (unitsPerMatch) {
            alcoholUnits = `${unitsPerMatch[2]} per ${unitsPerMatch[1]}ml`;
          } else {
            alcoholUnits = findAttr('alcohol units', 'units', 'alcohol units per');
          }
        }
      }

      // ──── STOCK STATUS ────
      const stockStatus = jsonLD?.offers?.availability
        ? (jsonLD.offers.availability.includes('InStock') ? 'In Stock' : 'Out of Stock')
        : getText('.stock.available span', '.stock span', '[class*="stock"] span') ||
          (bodyText.includes('In stock') || bodyText.includes('In Stock') ? 'In Stock' :
           bodyText.includes('Out of stock') || bodyText.includes('Out of Stock') ? 'Out of Stock' : null);

      // ──── BRAND ────
      const brand = jsonLD?.brand?.name ||
        findAttr('brand', 'distillery', 'producer', 'brewery', 'winery', 'manufacturer');

      // ──── IMAGE ────
      const imageUrl = jsonLD?.image ||
        getMeta('og:image') ||
        document.querySelector('.gallery-placeholder img, [class*="gallery"] img, .product.media img')?.src;

      // ──── URL ────
      const productUrl = jsonLD?.offers?.url || jsonLD?.url || window.location.href;

      // ════════════════════════════════════════
      // COLLECT ALL DYNAMIC ATTRIBUTES
      // ════════════════════════════════════════
      // Normalize attribute keys to proper case for CSV headers
      const normalizeKey = (key) => {
        return key
          .split(/[\s\/]+/)
          .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
          .join(' ')
          .replace(/\s*\(\s*/g, ' (')
          .replace(/\s*\)\s*/g, ') ')
          .replace(/\s*%\s*/g, '%')
          .trim();
      };

      const dynamicAttributes = {};
      Object.entries(attrs).forEach(([key, value]) => {
        if (value && value.length > 0) {
          dynamicAttributes[normalizeKey(key)] = value;
        }
      });

      return {
        sku,
        name,
        description,
        price: priceInclTax,
        priceExclTax,
        pricePer100ml,
        bulkDeal,
        alcoholUnits,
        stockStatus,
        brand,
        url: productUrl,
        imageUrl,
        dynamicAttributes,
      };
    });

    if (product) {
      product.category = categoryName;
    }

    return product;
  }

  // --------------------------------------------------------
  // MAIN
  // --------------------------------------------------------
  async run() {
    try {
      await this.init();

      // Verify access
      Logger.info('Verifying access...');
      await this.navigateTo(`${this.config.baseUrl}`);
      const title = await this.page.title();
      if (title.toLowerCase().includes('just a moment')) {
        Logger.error('Blocked. Pass Cloudflare first.');
        process.exit(1);
      }
      Logger.success(`Access OK: "${title}"\n`);

      const categorySummary = {};

      for (let c = 0; c < this.config.categoryUrls.length; c++) {
        const cat = this.config.categoryUrls[c];
        const catName = cat.replace(/^\//, '').replace(/-/g, ' ');

        Logger.info(`\n${'═'.repeat(60)}`);
        Logger.info(`📂 CATEGORY ${c + 1}/${this.config.categoryUrls.length}: ${catName.toUpperCase()}`);
        Logger.info('═'.repeat(60));

        // Step 1: Navigate to category
        await delay(this.config.crawlDelay);
        const catOk = await this.navigateTo(`${this.config.baseUrl}${cat}`);
        if (!catOk) {
          Logger.error(`Skipping ${catName}`);
          continue;
        }

        // Step 2: Scroll to load all products
        const totalLoaded = await this.scrollUntilAllLoaded();

        // Step 3: Collect URLs
        const productLinks = await this.collectProductURLs(catName);
        Logger.success(`  Found ${productLinks.length} products (${totalLoaded} on page)`);

        if (productLinks.length === 0) {
          await this.saveDebug(`cat_${catName.replace(/\s/g, '_')}_empty`);
          continue;
        }

        // Step 4: Visit each product page → extract → write to CSV
        Logger.info(`  🔍 Visiting each product page...\n`);

        const catCSV = await this.getCategoryCSV(catName);
        let catSuccess = 0;
        let catFail = 0;

        for (let i = 0; i < productLinks.length; i++) {
          const link = productLinks[i];
          const remaining = productLinks.length - i - 1;
          const etaMins = Math.round((remaining * 11) / 60);

          Logger.info(
            `  [${i + 1}/${productLinks.length}] ${link.name} | ` +
            `ETA: ~${etaMins}m | Total: ${this.totalScraped} | ${this.elapsed()}`
          );

          if (this.visitedUrls.has(link.url)) {
            Logger.debug(`    Skipped (already visited)`);
            continue;
          }

          const product = await this.scrapeProductPage(link.url, catName);

          if (product?.name) {
            // ✅ Add to BOTH CSVs (collect all, write at end)
            this.mainCSV.addProduct(product);
            catCSV.addProduct(product);

            this.totalScraped++;
            catSuccess++;

            Logger.success(
              `    ✓ ${product.name}` +
              ` | £${product.price || '?'}` +
              ` | SKU: ${product.sku || '?'}` +
              ` | ABV: ${product.strengthABV || '?'}` +
              ` | ${product.brand || '?'}` +
              ` → CSV ✏️`
            );
          } else {
            catFail++;
            Logger.warn(`    ✗ Failed: ${link.url}`);
          }
        }

        categorySummary[catName] = {
          found: productLinks.length,
          scraped: catSuccess,
          failed: catFail,
        };

        // Write category CSV with all discovered columns
        Logger.info(`\n  💾 Writing ${catName} CSV...`);
        await catCSV.writeAll();

        Logger.info(`  📊 ${catName}: ${catSuccess} scraped, ${catFail} failed`);
        Logger.info(`  📊 Total collected: ${this.totalScraped}`);
      }

      // Write main CSV with all discovered columns from all categories
      Logger.info(`\n💾 Writing main CSV with all products...`);
      await this.mainCSV.writeAll();

      // Final summary
      Logger.info(`\n${'═'.repeat(60)}`);
      Logger.info('📊 FINAL SUMMARY');
      Logger.info('═'.repeat(60));
      for (const [cat, s] of Object.entries(categorySummary)) {
        Logger.info(
          `  ${cat.padEnd(28)} Found: ${String(s.found).padStart(5)} | ` +
          `Scraped: ${String(s.scraped).padStart(5)} | Failed: ${String(s.failed).padStart(3)}`
        );
      }
      Logger.info(`  ${'─'.repeat(55)}`);
      Logger.info(`  ${'TOTAL'.padEnd(28)} ${String(this.totalScraped).padStart(5)} products`);
      Logger.info(`  ${'Elapsed'.padEnd(28)} ${this.elapsed()}`);
      Logger.info('═'.repeat(60));

      Logger.success(`\n🎉 ALL DONE!`);
      Logger.success(`📄 output/all_products.csv — ${this.totalScraped} products`);
      Logger.success(`📁 output/by_category/ — one CSV per category\n`);

    } catch (err) {
      Logger.error(`Fatal: ${err.message}`);
      console.error(err.stack);
      Logger.warn(`${this.totalScraped} products already saved to CSV before crash.`);
    } finally {
      if (this.page) {
        await this.page.close();
        Logger.info('Scraper tab closed.');
      }
    }
  }
}

const scraper = new ProductScraper(CONFIG);
scraper.run();