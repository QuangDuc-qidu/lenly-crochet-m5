class OrderError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const orderCodePattern = /^LENLY-[A-F0-9]{16}$/;
const variantIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function invalid(message) {
  return new OrderError(400, "INVALID_ORDER", message);
}

function cleanText(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function emailValue(value) {
  const email = cleanText(value).toLowerCase();
  return email.length <= 254 && /^[a-z0-9._+%'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) ? email : "";
}

function phoneValue(value) {
  const phone = cleanText(value).replace(/[ .-]/g, "").replace(/^\+84/, "0");
  return /^0[35789][0-9]{8}$/.test(phone) ? phone : "";
}

function contactDetails(body) {
  const recipient = cleanText(body?.recipient);
  const email = emailValue(body?.email);
  const phone = phoneValue(body?.phone);
  const address = cleanText(body?.address);
  if (recipient.length < 2 || recipient.length > 100) throw invalid("Vui lòng nhập họ tên người nhận hợp lệ.");
  if (!email || !phone) throw invalid("Vui lòng nhập email và số điện thoại Việt Nam hợp lệ.");
  if (address.length < 5 || address.length > 250) throw invalid("Vui lòng nhập địa chỉ cụ thể để shop giao hàng.");
  return { recipient, email, phone, address };
}

function cartInput(body) {
  const areaId = cleanText(body?.areaId);
  const items = body?.items;
  if (!areaId || areaId.length > 64) throw invalid("Vui lòng chọn khu vực giao hàng.");
  if (!Array.isArray(items) || !items.length || items.length > 30) {
    throw invalid("Đơn COD cần từ 1 đến 30 dòng hàng có sẵn.");
  }
  const quantities = new Map();
  for (const item of items) {
    const id = item?.variantId;
    const quantity = item?.quantity;
    if (typeof id !== "string" || !variantIdPattern.test(id) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw invalid("Biến thể hoặc số lượng sản phẩm không hợp lệ.");
    }
    const total = (quantities.get(id) ?? 0) + quantity;
    if (total > 99) throw invalid("Số lượng tối đa mỗi biến thể là 99.");
    quantities.set(id, total);
  }
  return {
    areaId,
    items: [...quantities].sort(([a], [b]) => a.localeCompare(b))
      .map(([variantId, quantity]) => ({ variantId, quantity })),
  };
}

module.exports = { OrderError, orderCodePattern, cleanText, emailValue, phoneValue, contactDetails, cartInput };
