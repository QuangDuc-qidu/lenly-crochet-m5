const { createHash, randomBytes } = require("node:crypto");
const { availabilityJoin, availableStock } = require("./inventory");
const { OrderError, orderCodePattern, cleanText, emailValue, phoneValue, cartInput, aggregateCartItems, contactDetails } = require("./validation");
const { resolveGifts, splitOrderItems } = require("./gifts");

const shippingFees = { inner: 20_000, outer: 30_000, other: 40_000 };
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
  return {
    code: row.code,
    status: row.status,
    paymentMethod: "cod",
    paymentStatus: "unpaid",
    createdAt: row.created_at,
    confirmedAt: row.confirmed_at,
    subtotal: row.subtotal,
    shippingFee: row.shipping_fee,
    total: row.subtotal + row.shipping_fee,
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
    SELECT id, province, district, ward, zone
    FROM cod_shipping_areas
    WHERE id = $1 AND is_active AND cod_enabled
  `, [areaId]);
  if (!area) throw new OrderError(400, "DELIVERY_UNAVAILABLE", "Shop chưa hỗ trợ COD tại khu vực này.");

  const configurations = await resolveGifts(db, gifts);
  const requested = aggregateCartItems(cart);
  const result = await db.query(`
    SELECT pv.id, p.id AS "productId", pv.name AS "variantName", p.name AS "productName",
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
  const subtotal = lines.reduce((total, line) => total + line.unitPrice * line.quantity, 0);
  const shippingFee = subtotal >= 300_000 ? 0 : shippingFees[area.zone];
  if (subtotal + shippingFee > 2_147_483_647) {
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
  const summary = { area, items: lines, subtotal, shippingFee, total: subtotal + shippingFee, ...splitOrderItems(lines, giftSets) };
  return { ...summary, quoteVersion: digest(summary) };
}

function createOrdersService(pool) {
  return {
    async shippingAreas() {
      const result = await pool.query(`
        SELECT id, province, district, ward
        FROM cod_shipping_areas WHERE is_active AND cod_enabled ORDER BY province, district, ward
      `);
      return result.rows;
    },

    quote(body) {
      return quote(pool, cartInput(body));
    },

    async create(body) {
      const input = cartInput(body);
      const contact = contactDetails(body);
      if (typeof body?.requestKey !== "string" || !uuidPattern.test(body.requestKey)
        || typeof body.quoteVersion !== "string" || !/^[0-9a-f]{64}$/.test(body.quoteVersion)) {
        throw new OrderError(400, "INVALID_CHECKOUT", "Vui lòng xem lại đơn trước khi đặt.");
      }
      const requestKey = body.requestKey.toLowerCase();
      const requestHash = digest({ input, contact, quoteVersion: body.quoteVersion });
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
        const summary = await quote(db, input);
        if (summary.quoteVersion !== body.quoteVersion) {
          throw new OrderError(409, "QUOTE_CHANGED", "Đơn giá hoặc phí giao đã thay đổi. Vui lòng xem lại đơn.");
        }
        const code = `LENLY-${randomBytes(8).toString("hex").toUpperCase()}`;
        const { rows: [order] } = await db.query(`
          INSERT INTO cod_orders (code, request_key, request_hash, recipient, email, phone,
            province, district, ward, address, subtotal, shipping_fee, gift_sets)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) RETURNING *
        `, [
          code, requestKey, requestHash, contact.recipient, contact.email, contact.phone,
          summary.area.province, summary.area.district, summary.area.ward, contact.address,
          summary.subtotal, summary.shippingFee, JSON.stringify(summary.giftSets ?? []),
        ]);
        for (const item of summary.items) {
          await db.query(`
            INSERT INTO cod_order_items (order_id, variant_id, product_name, variant_name, quantity, unit_price)
            VALUES ($1,$2,$3,$4,$5,$6)
          `, [order.id, item.variantId, item.productName, item.variantName, item.quantity, item.unitPrice]);
        }
        await db.query("INSERT INTO cod_order_events (order_id, event, actor) VALUES ($1, 'placed', 'guest')", [order.id]);
        await db.query("INSERT INTO cod_pending_emails (order_id, recipient_email) VALUES ($1, $2)", [order.id, order.email]);
        return publicOrder(order, summary.items);
      });
    },

    async lookup(body, ipAddress) {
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
            SELECT id, code, phone, subtotal, shipping_fee, created_at, confirmed_at, gift_sets,
              CASE WHEN status = 'pending' AND expires_at <= now() THEN 'expired' ELSE status END AS status
            FROM cod_orders
            WHERE code = $1 AND (email = $2 OR phone = $3)
          `, [code, email, phone]);
          order = result.rows[0];
        }
        if (order) {
          await db.query("DELETE FROM cod_lookup_attempts WHERE source_hash = $1", [source]);
          return { order: publicOrder(order, await orderItems(db, order.id)) };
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
        SELECT code, recipient, subtotal + shipping_fee AS total,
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
      };
    },

    async confirm(code, actor) {
      return transaction(pool, async db => {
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
          UPDATE cod_orders SET status = 'expired'
          WHERE status = 'pending' AND expires_at <= now() RETURNING id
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

module.exports = { createOrdersService };
