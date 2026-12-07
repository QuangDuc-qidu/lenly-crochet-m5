const { createHash, randomBytes } = require("node:crypto");
const { availabilityJoin, availableStock } = require("./inventory");
const { OrderError, orderCodePattern, cleanText, emailValue, phoneValue, cartInput, aggregateCartItems, contactDetails } = require("./validation");
const { resolveGifts, splitOrderItems } = require("./gifts");
const { prices, shippingFee: deliveryFee, voucherCode } = require("./pricing");

const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function publicOrder(row, items) {
  const productDiscount = row.product_discount ?? 0;
  const voucherDiscount = row.voucher_discount ?? 0;
  const total = row.subtotal - productDiscount - voucherDiscount + row.shipping_fee + (row.redelivery_fee ?? 0);
  return {
    code: row.code,
    status: row.status,
    paymentMethod: row.payment_method ?? "cod",
    paymentStatus: row.payment_status ?? "unpaid",
    paidAmount: row.paid_amount ?? 0,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    confirmedAt: row.confirmed_at,
    subtotal: row.subtotal,
    shippingFee: row.shipping_fee,
    total,
    productDiscount,
    voucherDiscount,
    voucherCode: row.voucher_code ?? null,
    redeliveryFee: row.redelivery_fee ?? 0,
    phoneSuffix: row.phone.slice(-3),
    items,
    ...splitOrderItems(items, row.gift_sets),
  };
}

async function orderItems(db, id) {
  const result = await db.query(`
    SELECT variant_id AS "variantId", product_name AS "productName",
      variant_name AS "variantName", quantity, unit_price AS "unitPrice"
    FROM cod_order_items WHERE order_id = $1 ORDER BY variant_id
  `, [id]);
  return result.rows;
}

async function quote(db, cart) {
  const { areaId, items, gifts } = cart;
  const { rows: [area] } = await db.query(`
    SELECT id, province, district, ward, zone, fee
    FROM cod_shipping_areas
    WHERE id = $1 AND is_active AND ($2 = 'sandbox' OR cod_enabled)
  `, [areaId, cart.paymentMethod ?? "cod"]);
  if (!area) throw new OrderError(400, "DELIVERY_UNAVAILABLE", "Shop chưa hỗ trợ phương thức đã chọn tại khu vực này.");

  const configurations = await resolveGifts(db, gifts);
  const requested = aggregateCartItems(cart);
  const result = await db.query(`
    SELECT pv.id, p.id AS "productId", p.category_id AS "categoryId", pv.name AS "variantName", p.name AS "productName",
      pv.price, ${availableStock} AS available, (pv.is_active AND p.is_active) AS active
    FROM product_variants pv
    JOIN products p ON p.id = pv.product_id
    ${availabilityJoin}
    WHERE pv.id = ANY($1::text[])
  `, [requested.map(item => item.variantId)]);
  const variants = new Map(result.rows.map(row => [row.id, row]));
  const lines = requested.map(item => {
    const variant = variants.get(item.variantId);
    if (!variant?.active || variant.available < item.quantity) {
      const sources = configurations
        .filter(gift => gift.items.some(part => part.variantId === item.variantId))
        .map(gift => gift.name);
      if (items.some(single => single.variantId === item.variantId)) sources.unshift("hàng lẻ");
      const name = variant?.productName ?? item.variantId;
      const reason = variant?.active ? "thiếu hàng" : "đã ngừng bán hoặc không tồn tại";
      const available = variant?.active ? variant.available : 0;
      throw new OrderError(409, "INSUFFICIENT_STOCK",
        `${name} (${item.variantId}) ${reason} trong ${[...new Set(sources)].join(", ")}. Toàn giỏ cần ${item.quantity}, hiện bán được ${available}, thiếu ${item.quantity - available}. Hãy chỉnh giỏ và thử lại.`);
    }
    return { ...item, productName: variant.productName, variantName: variant.variantName, unitPrice: variant.price };
  });
  const discounts = await prices(db, lines.map(line => ({
    ...line,
    productId: variants.get(line.variantId).productId,
    categoryId: variants.get(line.variantId).categoryId,
  })), cart.voucherCode);
  const netSubtotal = discounts.subtotal - discounts.productDiscount - discounts.voucherDiscount;
  const shippingFee = deliveryFee(area, netSubtotal);
  if (discounts.subtotal + shippingFee > 2_147_483_647) {
    throw new OrderError(400, "INVALID_TOTAL", "Tổng giá trị đơn vượt giới hạn hệ thống.");
  }
  const priced = new Map(lines.map(line => [line.variantId, line]));
  const giftSets = configurations.map(gift => {
    const items = gift.items.map(item => ({
      ...priced.get(item.variantId), ...item, productId: variants.get(item.variantId).productId,
    }));
    const unitPrice = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
    return { ...gift, items, unitPrice, total: unitPrice * gift.setQuantity };
  });
  const summary = {
    area, items: lines, ...discounts, netSubtotal, shippingFee, total: netSubtotal + shippingFee,
    paymentMethod: cart.paymentMethod ?? "cod", ...splitOrderItems(lines, giftSets),
  };
  return { ...summary, quoteVersion: digest(summary) };
}

function createOrdersService(pool) {
  return {
    async shippingAreas(online = false) {
      const result = await pool.query(`
        SELECT id, province, district, ward, cod_enabled AS "codEnabled"
        FROM cod_shipping_areas WHERE is_active AND ($1 OR cod_enabled) ORDER BY province, district, ward
      `, [online]);
      return result.rows;
    },

    quote(body) {
      return quote(pool, cartInput(body));
    },

    async create(body, account = null) {
      const input = cartInput(body);
      const contact = contactDetails(body);
      if (typeof body?.requestKey !== "string" || !uuidPattern.test(body.requestKey)
        || typeof body.quoteVersion !== "string" || !/^[0-9a-f]{64}$/.test(body.quoteVersion)) {
        throw new OrderError(400, "INVALID_CHECKOUT", "Vui lòng xem lại đơn trước khi đặt.");
      }
      const requestKey = body.requestKey.toLowerCase();
      const requestHash = digest({ input, contact, quoteVersion: body.quoteVersion, ...(account ? { account: account.id } : {}) });
      return transaction(pool, async db => {
        // Cùng một lần đặt chỉ được tạo một đơn, kể cả khi gửi lại sau mất kết nối.
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [requestKey]);
        const existing = await db.query("SELECT * FROM cod_orders WHERE request_key = $1", [requestKey]);
        if (existing.rowCount) {
          const order = existing.rows[0];
          if (order.request_hash !== requestHash) {
            throw new OrderError(409, "REQUEST_ALREADY_USED", "Yêu cầu này đã được sử dụng cho một đơn khác.");
          }
          return publicOrder(order, await orderItems(db, order.id));
        }
        // Khóa biến thể theo thứ tự cố định trước khi đọc lại lượng còn bán.
        await db.query("SELECT id FROM product_variants WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE", [
          aggregateCartItems(input).map(item => item.variantId),
        ]);
        if (input.voucherCode) {
          await db.query("SELECT code FROM shop_vouchers WHERE code = $1 FOR UPDATE", [input.voucherCode]);
        }
        const summary = await quote(db, input);
        if (summary.quoteVersion !== body.quoteVersion) {
          throw new OrderError(409, "QUOTE_CHANGED", "Đơn giá hoặc phí giao đã thay đổi. Vui lòng xem lại đơn.");
        }
        const code = `LENLY-${randomBytes(8).toString("hex").toUpperCase()}`;
        const { rows: [order] } = await db.query(`
          INSERT INTO cod_orders (code, request_key, request_hash, recipient, email, phone,
            province, district, ward, address, subtotal, shipping_fee, gift_sets, account_id,
            payment_method, status, expires_at, product_discount, voucher_discount, voucher_code)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,
            CASE WHEN $15 = 'sandbox' THEN 'awaiting_payment' ELSE 'pending' END,
            CASE WHEN $15 = 'sandbox' THEN now() + interval '25 minutes' ELSE now() + interval '48 hours' END,
            $16,$17,$18) RETURNING *
        `, [
          code, requestKey, requestHash, contact.recipient, contact.email, contact.phone,
          summary.area.province, summary.area.district, summary.area.ward, contact.address,
          summary.subtotal, summary.shippingFee, JSON.stringify(summary.giftSets ?? []), account?.id ?? null,
          summary.paymentMethod, summary.productDiscount, summary.voucherDiscount, summary.voucherCode,
        ]);
        for (const item of summary.items) {
          await db.query(`
            INSERT INTO cod_order_items (order_id, variant_id, product_name, variant_name, quantity, unit_price)
            VALUES ($1,$2,$3,$4,$5,$6)
          `, [order.id, item.variantId, item.productName, item.variantName, item.quantity, item.unitPrice]);
        }
        await db.query("INSERT INTO cod_order_events (order_id, event, actor) VALUES ($1, 'placed', $2)", [
          order.id, account ? "customer:" + account.id : "guest",
        ]);
        await db.query("INSERT INTO cod_pending_emails (order_id, recipient_email) VALUES ($1, $2)", [order.id, order.email]);
        return publicOrder(order, summary.items);
      });
    },

    async lookup(body, ipAddress, guestOnly = false) {
      const code = cleanText(body?.code).toUpperCase();
      const email = emailValue(body?.contact);
      const phone = phoneValue(body?.contact);
      const source = digest(ipAddress ?? "unknown");
      return transaction(pool, async db => {
        await db.query("INSERT INTO cod_lookup_attempts (source_hash) VALUES ($1) ON CONFLICT DO NOTHING", [source]);
        const { rows: [attempt] } = await db.query(`
          SELECT locked_until > now() AS locked
          FROM cod_lookup_attempts WHERE source_hash = $1 FOR UPDATE
        `, [source]);
        if (attempt.locked) return { locked: true };
        let order;
        if (orderCodePattern.test(code) && (email || phone)) {
          const result = await db.query(`
            SELECT *, CASE WHEN status IN ('pending','awaiting_payment') AND expires_at <= now()
              THEN CASE WHEN status = 'awaiting_payment' THEN 'cancelled' ELSE 'expired' END ELSE status END AS actual_status
            FROM cod_orders
            WHERE code = $1 AND (email = $2 OR phone = $3) AND (NOT $4 OR account_id IS NULL)
          `, [code, email, phone, guestOnly]);
          order = result.rows[0];
        }
        if (order) {
          await db.query("DELETE FROM cod_lookup_attempts WHERE source_hash = $1", [source]);
          const visible = publicOrder({ ...order, status: order.actual_status }, await orderItems(db, order.id));
          visible.refunds = (await db.query(
            "SELECT amount,status,method,due_at AS at FROM shop_refunds WHERE cod_order_id=$1 ORDER BY id", [order.id],
          )).rows;
          return { order: visible };
        }
        const failed = await db.query(`
          UPDATE cod_lookup_attempts SET
            failed_count = CASE WHEN locked_until <= now() THEN 1 ELSE failed_count + 1 END,
            locked_until = CASE
              WHEN locked_until <= now() THEN NULL
              WHEN failed_count + 1 >= 5 THEN now() + interval '15 minutes'
              ELSE NULL
            END,
            updated_at = now()
          WHERE source_hash = $1 RETURNING locked_until IS NOT NULL AS locked
        `, [source]);
        return failed.rows[0];
      });
    },

    async list() {
      const result = await pool.query(`
        SELECT code, recipient, subtotal + shipping_fee - product_discount - voucher_discount + redelivery_fee AS total,
          created_at AS "createdAt", confirmed_at AS "confirmedAt",
          CASE WHEN status = 'pending' AND expires_at <= now() THEN 'expired' ELSE status END AS status,
          (status = 'pending' AND expires_at > now() AND created_at <= now() - interval '24 hours') AS "needsReminder"
        FROM cod_orders ORDER BY created_at DESC, id DESC LIMIT 100
      `);
      return result.rows;
    },

    async detail(code) {
      const result = await pool.query(`
        SELECT *, CASE WHEN status = 'pending' AND expires_at <= now() THEN 'expired' ELSE status END AS actual_status
        FROM cod_orders WHERE code = $1
      `, [code]);
      if (!result.rowCount) throw new OrderError(404, "ORDER_NOT_FOUND", "Không tìm thấy đơn hàng.");
      const order = result.rows[0];
      return {
        ...publicOrder({ ...order, status: order.actual_status }, await orderItems(pool, order.id)),
        recipient: order.recipient,
        email: order.email,
        phone: order.phone,
        address: order.address,
        province: order.province,
        district: order.district,
        ward: order.ward,
        events: (await pool.query("SELECT event, actor, occurred_at AS at, details FROM cod_order_events WHERE order_id = $1 ORDER BY id", [order.id])).rows,
      };
    },

    async confirm(code, actor) {
      return transaction(pool, async db => {
        const { rows: [candidate] } = await db.query("SELECT id,status,expires_at > now() AS valid FROM cod_orders WHERE code=$1 FOR UPDATE", [code]);
        if (candidate?.status === "pending" && candidate.valid) {
          await db.query("SELECT v.id FROM product_variants v JOIN cod_order_items i ON i.variant_id=v.id "
            + "WHERE i.order_id=$1 ORDER BY v.id FOR UPDATE OF v", [candidate.id]);
          const { rows } = await db.query(
            "SELECT v.stock_quantity,i.quantity FROM cod_order_items i JOIN product_variants v ON v.id=i.variant_id WHERE i.order_id=$1",
            [candidate.id],
          );
          if (rows.some(row => row.stock_quantity < row.quantity)) {
            throw new OrderError(409,"PHYSICAL_STOCK_SHORT","Tồn thực tế không đủ. Từ chối hoặc liên hệ khách trước khi tiếp tục.");
          }
        }
        const result = await db.query(`
          UPDATE cod_orders SET status = 'confirmed', confirmed_at = now(), confirmed_by = $2
          WHERE code = $1 AND status = 'pending' AND expires_at > now()
          RETURNING id, code, status, confirmed_at AS "confirmedAt"
        `, [code, actor]);
        if (!result.rowCount) {
          const current = await db.query(`
            SELECT code, status, confirmed_at AS "confirmedAt" FROM cod_orders WHERE code = $1
          `, [code]);
          if (!current.rowCount) throw new OrderError(404, "ORDER_NOT_FOUND", "Không tìm thấy đơn hàng.");
          if (current.rows[0].status === "confirmed") return current.rows[0];
          throw new OrderError(409, "ORDER_NOT_PENDING", "Đơn đã hết hạn hoặc đã được xử lý.");
        }
        const { id, ...order } = result.rows[0];
        await db.query("INSERT INTO cod_order_events (order_id, event, actor) VALUES ($1, 'confirmed', $2)", [id, actor]);
        return order;
      });
    },

    async maintain() {
      await pool.query(`
        WITH expired AS (
          UPDATE cod_orders SET status = CASE WHEN status = 'awaiting_payment' THEN 'cancelled' ELSE 'expired' END,
            voucher_released_at = CASE WHEN voucher_code IS NOT NULL AND EXISTS (
              SELECT 1 FROM shop_vouchers WHERE code = voucher_code AND ends_at > now()
            ) THEN COALESCE(voucher_released_at, now()) ELSE voucher_released_at END
          WHERE status IN ('pending','awaiting_payment') AND expires_at <= now() RETURNING id
        )
        INSERT INTO cod_order_events (order_id, event, actor)
        SELECT id, 'expired', 'system' FROM expired ON CONFLICT DO NOTHING
      `);
      await pool.query(`
        INSERT INTO cod_order_events (order_id, event, actor)
        SELECT id, 'reminder_due', 'system' FROM cod_orders
        WHERE status = 'pending' AND expires_at > now() AND created_at <= now() - interval '24 hours'
        ON CONFLICT DO NOTHING
      `);
      await pool.query("DELETE FROM cod_lookup_attempts WHERE updated_at < now() - interval '1 day'");
    },
  };
}

module.exports = { createOrdersService, transaction, orderItems, publicOrder };
