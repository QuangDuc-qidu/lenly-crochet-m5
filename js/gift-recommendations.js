import { giftSets } from './gift-sets.js';
import { getItemsTotal, getProductById, formatPrice } from './product-utils.js';

export function recommendGiftSets(budget, templates = giftSets,
  resolveItem = item => getProductById(item.productId)) {
  if (!Number.isSafeInteger(budget) || budget <= 0) return [];

  const recommendations = [];
  for (const gift of templates) {
    if (!gift?.items?.length) continue;
    try {
      const unitTotal = getItemsTotal(gift.items, resolveItem);
      if (unitTotal > budget) continue;

      const demand = new Map();
      const items = gift.items.map(item => {
        const product = resolveItem(item);
        const key = item.variantId ?? item.productId;
        const quantity = (demand.get(key) ?? 0) + item.quantity;
        if (!Number.isSafeInteger(product.stockDemo) || quantity > product.stockDemo) {
          throw new RangeError('Không đủ tồn để gợi ý bộ mẫu.');
        }
        demand.set(key, quantity);
        return { ...item, product };
      });
      const remainingBudget = budget - unitTotal;
      recommendations.push({
        giftSetId: gift.id, name: gift.name, items, unitTotal, remainingBudget,
        formattedUnitTotal: formatPrice(unitTotal), formattedRemainingBudget: formatPrice(remainingBudget),
        allowedProductIds: [...(gift.allowedProductIds ?? [])],
      });
    } catch {
      // Bộ mẫu không còn đủ món, giá hoặc lượng bán được sẽ không được gợi ý.
    }
  }
  return recommendations.sort((a, b) => a.unitTotal - b.unitTotal || a.giftSetId.localeCompare(b.giftSetId));
}
