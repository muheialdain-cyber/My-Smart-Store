import * as cheerio from 'cheerio';

// Common SHEIN SKU regex: 2 letters (sw, sz, sc, sh, sb, sm, st, sp, sx, ss, sf, sg, sl, sa, si, sr, se) + 10-16 digits
const SHEIN_SKU_REGEX = /\b(s[a-z]\d{9,18})\b/i;
const URL_REGEX = /(https?:\/\/[^\s]+)/gi;

export function extractSheinLinksAndSku(text = '') {
  const urls = (text.match(URL_REGEX) || []).filter((u) => /shein\.(com|top|co)/i.test(u));
  const skuMatch = text.match(SHEIN_SKU_REGEX);
  const goodsIdMatch = text.match(/-p-(\d{5,12})\.html/i) || text.match(/goods_id=(\d{5,12})/i);

  return {
    urls,
    primaryUrl: urls[0] || '',
    sku: skuMatch ? skuMatch[1].toLowerCase() : '',
    goodsId: goodsIdMatch ? goodsIdMatch[1] : '',
  };
}

function parsePriceNumber(val) {
  if (val === undefined || val === null) return 0;
  const cleaned = String(val).replace(/[^\d.]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export function buildSheinSearchUrl(query = '') {
  const q = String(query || '').trim();
  if (!q) return '';
  return `https://ar.shein.com/pdsearch/${encodeURIComponent(q)}/`;
}

/**
 * Fetches SHEIN product metadata (title, image, SKU, original price, and Red Price / salePrice).
 * Respects anti-bot/CAPTCHA responses cleanly without attempting to bypass challenges.
 */
export async function lookupSheinProduct({ url = '', sku = '', query = '' }) {
  let targetUrl = url?.trim() || '';
  let detectedSku = sku?.trim() || '';
  const searchQuery = String(query || '').trim();
  const sheinSearchUrl = targetUrl || buildSheinSearchUrl(detectedSku || searchQuery);

  if (!targetUrl && (detectedSku || searchQuery)) {
    targetUrl = buildSheinSearchUrl(detectedSku || searchQuery);
  }
  if (!targetUrl) {
    return { ok: false, searchUrl: '', error: 'يرجى إدخال رابط شي إن أو كود SKU أو كلمات البحث.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(targetUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ar-SA,ar;q=0.9,en-US;q=0.8,en;q=0.7',
      },
    });

    const finalUrl = res.url || targetUrl;
    const html = await res.text();

    // Detect anti-bot challenge cleanly (do not bypass CAPTCHAs)
    if (
      res.status === 403 ||
      /captcha|verify you are human|geetest|risk\/challenge/i.test(html.slice(0, 6000))
    ) {
      const parsed = extractSheinLinksAndSku(finalUrl);
      return {
        ok: false,
        challengeDetected: true,
        url: finalUrl,
        searchUrl: sheinSearchUrl,
        sku: detectedSku || parsed.sku,
        goodsId: parsed.goodsId,
        error:
          'تعذر جلب السعر تلقائياً من موقع شي إن حالياً. يمكنك فتح الرابط أو إدخال السعر الأحمر يدوياً لحساب التكلفة فوراً.',
      };
    }

    const $ = cheerio.load(html);
    let title =
      $('meta[property="og:title"]').attr('content') ||
      $('title').text() ||
      '';
    let imageUrl = $('meta[property="og:image"]').attr('content') || '';
    let redPrice = 0;
    let originalPrice = 0;
    let currency = 'SAR';

    // 1. Try JSON-LD Product schema
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const raw = $(el).html();
        if (!raw) return;
        const data = JSON.parse(raw);
        const list = Array.isArray(data) ? data : [data];
        for (const obj of list) {
          if (obj['@type'] === 'Product') {
            if (obj.name && !title) title = obj.name;
            if (obj.sku && !detectedSku) detectedSku = String(obj.sku);
            if (obj.image && !imageUrl) {
              imageUrl = Array.isArray(obj.image) ? obj.image[0] : String(obj.image);
            }
            const offers = Array.isArray(obj.offers) ? obj.offers[0] : obj.offers;
            if (offers) {
              const p = parsePriceNumber(offers.price || offers.lowPrice);
              if (p > 0) redPrice = p;
              if (offers.priceCurrency) currency = String(offers.priceCurrency).toUpperCase();
            }
          }
        }
      } catch {
        // ignore malformed JSON-LD
      }
    });

    // 2. Try embedded SHEIN productIntroData JSON patterns
    const saleMatch = html.match(/"salePrice"\s*:\s*\{[^}]*"amount"\s*:\s*"?([\d.]+)"?/i);
    const retailMatch = html.match(/"retailPrice"\s*:\s*\{[^}]*"amount"\s*:\s*"?([\d.]+)"?/i);
    const specialMatch = html.match(/"specialPrice"\s*:\s*\{[^}]*"amount"\s*:\s*"?([\d.]+)"?/i);
    const skuJsonMatch = html.match(/"goods_sn"\s*:\s*"(s[a-z]\d{8,18})"/i);
    const nameJsonMatch = html.match(/"goods_name"\s*:\s*"([^"]+)"/i);

    if (specialMatch && parsePriceNumber(specialMatch[1]) > 0) {
      redPrice = parsePriceNumber(specialMatch[1]);
    } else if (saleMatch && parsePriceNumber(saleMatch[1]) > 0) {
      redPrice = parsePriceNumber(saleMatch[1]);
    }
    if (retailMatch && parsePriceNumber(retailMatch[1]) > 0) {
      originalPrice = parsePriceNumber(retailMatch[1]);
    }
    if (skuJsonMatch && !detectedSku) detectedSku = skuJsonMatch[1];
    if (nameJsonMatch && (!title || title.length < 6)) title = nameJsonMatch[1];

    // 3. Fallback search result card extraction if pdsearch page returned cards
    if (redPrice <= 0) {
      const firstCard = $('[data-cat-id], .S-product-item, .product-card').first();
      if (firstCard.length) {
        const cardTitle = firstCard.find('a[title], .product-card__goods-title').first().attr('title') || firstCard.find('.S-product-item__link').text().trim();
        const cardPriceTxt = firstCard.find('.normal-price-ctn__sale-price, .product-card__prices-info').first().text();
        const parsedCardPrice = parsePriceNumber(cardPriceTxt);
        if (parsedCardPrice > 0) redPrice = parsedCardPrice;
        if (cardTitle && (!title || /shein|شي إن/i.test(title))) title = cardTitle;
      }
    }

    // Normalize currency hint from URL domain
    if (/us\.shein\.com/i.test(finalUrl) && currency !== 'SAR') currency = 'USD';
    if (/ar\.shein\.com|sa\.shein\.com/i.test(finalUrl)) currency = 'SAR';

    title = title.replace(/\s*\|\s*SHEIN.*$/i, '').trim();
    if (imageUrl && imageUrl.startsWith('//')) imageUrl = 'https:' + imageUrl;

    const urlInfo = extractSheinLinksAndSku(finalUrl);
    if (!detectedSku && urlInfo.sku) detectedSku = urlInfo.sku;

    return {
      ok: true,
      url: finalUrl,
      searchUrl: sheinSearchUrl,
      sku: detectedSku,
      goodsId: urlInfo.goodsId,
      title: title || searchQuery || (detectedSku ? `منتج شي إن (${detectedSku})` : 'منتج شي إن'),
      imageUrl,
      redPrice,
      originalPrice: originalPrice || redPrice,
      currency,
      needsManualPrice: redPrice <= 0,
    };
  } catch (err) {
    const parsed = extractSheinLinksAndSku(targetUrl);
    return {
      ok: false,
      url: targetUrl,
      searchUrl: sheinSearchUrl,
      sku: detectedSku || parsed.sku,
      goodsId: parsed.goodsId,
      error: `تعذر جلب صفحة شي إن تلقائياً (${err.name === 'AbortError' ? 'انتهت المهلة' : err.message}). يمكنك فتح رابط البحث أو إدخال السعر الأحمر يدوياً لحساب التكلفة فوراً.`,
    };
  } finally {
    clearTimeout(timeout);
  }
}
