export function materialBatchOrigin(batch) {
  if (batch?.sourceOrderType === 'PRODUCT_LOT' || Number(batch?.sourceProductLotId) > 0) {
    return '自制组件';
  }
  if (batch?.sourceOrderType === 'PURCHASE_RECEIPT' || Number(batch?.supplierId) > 0) {
    return '外购入料';
  }
  return '';
}
