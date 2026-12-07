import { getItemsTotal, getProductById } from './product-utils.js';

let catalog;
let variantProducts;

export function usesSampleCatalog() {
  return location.protocol === 'file:' || location.hostname.endsWith('.github.io')
    || new URLSearchParams(location.search).get('catalog') === 'static';
}

export function usePurchaseCatalog(products) {
  catalog = new Map(products.map(product => [product.id, product]));
  variantProducts = new Map(products.flatMap(product => product.variants.map(variant => [variant.id, product.id])));
}

export function getPurchaseVariant(variantId) {
  const productId = catalog ? variantProducts.get(variantId) : variantId.replace(/-DEFAULT$/, '');
  return getPurchaseItem({ productId, variantId });
}

export async function fetchPurchaseData(path) {
  const response = await fetch(path, {
    headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Không tải được dữ liệu mua hàng. Vui lòng thử lại.');
  const payload = await response.json();
  if (!Array.isArray(payload?.data)) throw new Error('Dữ liệu mua hàng không hợp lệ.');
  return payload.data;
}

export function getPurchaseItem({ productId, variantId }) {
  if (!catalog) {
    const product = getProductById(productId);
    if (!product || (variantId && variantId !== productId + '-DEFAULT')) return null;
    return { ...product, variantId: productId + '-DEFAULT', variantName: 'Mặc định' };
  }
  const product = catalog.get(productId);
  if (!product) return null;
  const variant = variantId
    ? product.variants.find(candidate => candidate.id === variantId)
    : product.variants.find(candidate => candidate.id === productId + '-DEFAULT') ?? product.variants[0];
  if (!variant) return null;
  const parts = [variant.name, variant.color, variant.size].filter(Boolean);
  return { ...product, price: variant.price, stockDemo: variant.stockQuantity, color:variant.color, size:variant.size,
    variantId: variant.id, variantName: parts.join(' · ') };
}

export function purchaseItemsTotal(items) {
  return getItemsTotal(items, getPurchaseItem);
}
