import { getCart, removePurchasedLines } from './cart.js';
import { formatPrice } from './product-utils.js';
import { getPurchaseItem, usePurchaseCatalog } from './purchase-catalog.js';

const find = selector => document.querySelector(selector);
const message = find('[data-message]');
const statuses = {
    pending: 'Chờ xác nhận', confirmed: 'Đã xác nhận', expired: 'Đã hủy do quá hạn',
    awaiting_payment: 'Chờ thanh toán', preparing: 'Đang chuẩn bị hàng', shipping: 'Đang giao',
    delivery_failed: 'Giao hàng thất bại', completed: 'Hoàn thành', cancelled: 'Đã hủy',
};
const paymentLabels = {
    unpaid: 'Chưa thanh toán', processing: 'Đang xử lý', payment_failed: 'Thanh toán thất bại',
    paid: 'Đã thanh toán', refund_pending: 'Chờ hoàn tiền', refunding:'Đang hoàn tiền', refunded: 'Đã hoàn tiền', refund_failed: 'Hoàn tiền thất bại',
};

function node(tag, text) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    return element;
}

function show(text = '', error = false) {
    message.textContent = text;
    message.dataset.error = String(error);
}

async function api(path, body) {
    const response = await fetch(path, {
        cache: 'no-store',
        headers: body === undefined ? { Accept: 'application/json' } : {
            Accept: 'application/json', 'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
    let payload;
    try { payload = await response.json(); } catch {
        throw new Error('Hãy mở trang này trên bản Lenly có máy chủ Express đang chạy.');
    }
    if (!response.ok) {
        const error = new Error(payload.error?.message ?? 'Không thể xử lý yêu cầu lúc này.');
        error.status = response.status;
        error.code = payload.error?.code;
        throw error;
    }
    return payload.data;
}

function totals(element, data) {
    element.replaceChildren();
    for (const [label, text] of [
        ['Tiền hàng', formatPrice(data.subtotal)],
        ...(data.productDiscount ? [['Khuyến mãi', '-' + formatPrice(data.productDiscount)]] : []),
        ...(data.voucherDiscount ? [['Voucher', '-' + formatPrice(data.voucherDiscount)]] : []),
        ['Phí giao', formatPrice(data.shippingFee)],
        ...(data.redeliveryFee ? [['Phí giao lại', formatPrice(data.redeliveryFee)]] : []),
        ['Tổng thanh toán', formatPrice(data.total)],
    ]) {
        element.append(node('dt', label), node('dd', text));
    }
    element.hidden = false;
}

function fillOrder(element, order) {
    const list = node('ul');
    list.className = 'order-data';
    for (const item of order.singleItems ?? order.items) {
        list.append(node('li', `${item.productName} · ${item.variantName} × ${item.quantity} · ${formatPrice(item.unitPrice)} / món`));
    }
    for (const gift of order.giftSets ?? []) {
        const row = node('li');
        row.append(node('strong', `${gift.name} × ${gift.setQuantity} bộ · ${formatPrice(gift.unitPrice)}/bộ`));
        const parts = node('ul');
        for (const item of gift.items) {
            parts.append(node('li', `${item.productName} · ${item.variantName} × ${item.quantity}/bộ · ${formatPrice(item.unitPrice)}/món`));
        }
        row.append(parts, node('p', 'Gói cơ bản miễn phí cho từng bộ.'));
        list.append(row);
    }
    const prices = node('dl');
    prices.className = 'order-totals';
    totals(prices, order);
    element.replaceChildren(
        node('p', `Mã đơn ${order.code}`),
        node('p', [statuses[order.status], order.paymentMethod === 'sandbox' ? 'Thanh toán thử nghiệm' : 'COD',
            paymentLabels[order.paymentStatus]].filter(Boolean).join(' · ')),
        list,
        prices,
    );
    if (order.phoneSuffix) element.append(node('p', `Điện thoại •••${order.phoneSuffix}`));
    for (const refund of order.refunds ?? []) {
        element.append(node('p',[paymentLabels[refund.status],formatPrice(refund.amount),refund.method].join(' · ')));
    }
}

function paymentButton(element, order, contact) {
    if (order.status !== 'awaiting_payment') return;
    const button = node('button', 'Tiếp tục thanh toán thử nghiệm');
    button.type = 'button';
    button.className = 'button button-primary';
    button.addEventListener('click', async () => {
        button.disabled = true;
        try {
            const payment = await api('./api/order-flow/payments/start', { kind: 'ready', code: order.code, contact });
            sessionStorage.setItem('lenly-payment-return', './track-order.html?code=' + encodeURIComponent(order.code));
            location.assign(payment.url);
        } catch (error) {
            show(error.message, true);
            button.disabled = false;
        }
    });
    element.append(button);
}

async function checkout() {
    const form = find('[data-checkout]');
    const quoteArea = find('[data-quote]');
    const button = find('[data-checkout-action]');
    const direct = new URLSearchParams(location.search).get('product');
    const cart = direct ? [] : getCart().lines;
    const cartLines = direct ? [{ productId: direct, quantity: 1 }] : cart;
    if (!cartLines.length) {
        show('Giỏ đang trống. Chọn sản phẩm để tiếp tục.');
        return;
    }
    const [catalog, areas, payment] = await Promise.all([
        api('./api/products'), api('./api/order-flow/shipping-areas?method=sandbox'),
        api('./api/order-flow/payments/config').catch(() => null),
    ]);
    find('[data-online-payment]').disabled = !payment?.enabled;
    if (!areas.length) {
        show('Shop chưa cấu hình khu vực giao COD.', true);
        return;
    }
    for (const area of areas) {
        const option = node('option', `${area.province} · ${area.district} · ${area.ward}`);
        option.value = area.id;
        option.dataset.cod = String(area.codEnabled !== false);
        form.elements.areaId.append(option);
    }
    const areaSelect = form.elements.areaId;
    const updateAreas = () => {
        const online = form.elements.paymentMethod.value === 'sandbox';
        for (const option of areaSelect.options) option.disabled = !online && option.dataset.cod === 'false';
        if (areaSelect.selectedOptions[0]?.disabled) areaSelect.value = '';
    };
    updateAreas();
    form.elements.paymentMethod.addEventListener('change', updateAreas);
    const account = await api('./api/order-flow/account').catch(() => null);
    if (account) {
        form.elements.email.value = account.email;
        form.elements.recipient.value = account.name;
        const addresses = await api('./api/order-flow/account/addresses').catch(() => []);
        const saved = form.elements.savedAddress;
        find('[data-saved-address]').hidden = !addresses.length;
        for (const address of addresses) {
            const option = node('option', address.recipient + ' · ' + address.address);
            option.value = address.id;
            saved.append(option);
        }
        saved.addEventListener('change', () => {
            const address = addresses.find(item => item.id === saved.value);
            if (!address) return;
            for (const key of ['recipient','phone','address']) form.elements[key].value = address[key];
            if ([...areaSelect.options].some(option => option.value === address.area_id && !option.disabled)) {
                areaSelect.value = address.area_id;
            }
            resetQuote();
        });
    }
    const products = new Map(catalog.map(product => [product.id, product]));
    usePurchaseCatalog(catalog);
    const controls = [];
    const gifts = [];
    for (const line of cartLines) {
        if (line.type === 'gift') {
            const block = node('div');
            block.className = 'order-line';
            block.append(node('h3', `${line.name} × ${line.setQuantity} bộ`));
            const parts = node('ul');
            const items = line.items.map(item => {
                const product = getPurchaseItem(item);
                const variantId = item.variantId ?? product?.variantId ?? item.productId + '-DEFAULT';
                const name = product ? `${product.name} · ${product.variantName}` : variantId;
                parts.append(node('li', `${name} × ${item.quantity}/bộ`));
                return { variantId, quantity: item.quantity };
            });
            block.append(parts, node('p', 'Gói cơ bản miễn phí cho từng bộ. Bạn có thể chỉnh số bộ trong giỏ hàng.'));
            find('[data-lines]').append(block);
            gifts.push({ giftSetId: line.giftSetId, setQuantity: line.setQuantity, items });
            continue;
        }
        const product = products.get(line.productId);
        if (direct && !product?.variants.some(variant => variant.stockQuantity > 0)) {
            show(`Sản phẩm ${line.productId} đang hết hàng hoặc ngừng bán. Vui lòng quay lại kiểm tra giỏ.`, true);
            return;
        }
        const block = node('div');
        block.className = 'order-line';
        const label = node('label', 'Biến thể');
        const select = node('select');
        select.required = true;
        const variants = product?.variants ?? [];
        const preferredId = line.variantId ?? (variants.find(variant => variant.id === line.productId + '-DEFAULT')
            ?? variants.find(variant => variant.stockQuantity > 0) ?? variants[0])?.id ?? line.productId + '-DEFAULT';
        for (const variant of variants) {
            const description = [variant.name, variant.color, variant.size, formatPrice(variant.price)].filter(Boolean).join(' · ');
            const option = node('option', variant.stockQuantity ? description : `${description} · Hết hàng`);
            option.value = variant.id;
            option.disabled = variant.id !== preferredId && !variant.stockQuantity;
            select.append(option);
        }
        if (!variants.some(variant => variant.id === preferredId)) {
            const unavailable = node('option', `${preferredId} không còn bán`);
            unavailable.value = preferredId;
            select.prepend(unavailable);
        }
        select.value = preferredId;
        label.append(select);
        const quantityLabel = node('label', 'Số lượng');
        const quantity = node('input');
        quantity.type = 'number';
        quantity.min = '1';
        quantity.max = '99';
        quantity.step = '1';
        quantity.required = true;
        quantity.value = line.quantity;
        quantityLabel.append(quantity);
        block.append(node('h3', product?.name ?? line.productId), label, quantityLabel);
        find('[data-lines]').append(block);
        controls.push({ select, quantity });
    }
    form.hidden = false;
    let summary;
    let requestKey;
    let formVersion = 0;

    function resetQuote() {
        formVersion += 1;
        summary = undefined;
        quoteArea.hidden = true;
        button.textContent = 'Xem giá và phí giao';
    }
    form.addEventListener('input', resetQuote);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        button.disabled = true;
        show('');
        const fields = Object.fromEntries(new FormData(form));
        const items = controls.map(({ select, quantity }) => ({ variantId: select.value, quantity: Number(quantity.value) }));
        const selection = { items, ...(gifts.length ? { gifts } : {}) };
        try {
            if (!summary) {
                const version = formVersion;
                const quoted = await api('./api/order-flow/cod/quote', {
                    areaId: fields.areaId, voucherCode: fields.voucherCode, paymentMethod: fields.paymentMethod, ...selection,
                });
                if (version !== formVersion) return;
                summary = quoted;
                totals(quoteArea, summary);
                requestKey = crypto.randomUUID();
                button.textContent = fields.paymentMethod === 'cod' ? 'Xác nhận đặt COD' : 'Xác nhận đặt và thanh toán';
                show('Kiểm tra tổng tiền rồi xác nhận đặt hàng.');
                return;
            }
            const order = await api('./api/order-flow/cod/orders', {
                ...fields, ...selection, requestKey, quoteVersion: summary.quoteVersion,
            });
            const updatedCart = direct ? null : removePurchasedLines(cart);
            form.hidden = true;
            find('[data-order-result]').hidden = false;
            fillOrder(find('[data-result-content]'), order);
            paymentButton(find('[data-result-content]'), order, fields.email);
            find('[data-track-link]').href = './track-order.html?code=' + encodeURIComponent(order.code);
            show(updatedCart?.ok === false
                ? 'Đơn đã được tạo. Giỏ trên máy chưa lưu được thay đổi. Hãy giữ mã đơn để tra cứu.'
                : 'Hãy lưu mã đơn để tra cứu cùng email hoặc số điện thoại.');
        } catch (error) {
            if (error.status === 409 || error.code === 'VOUCHER_INVALID') resetQuote();
            if (error.code === 'VOUCHER_INVALID') form.elements.voucherCode.value = '';
            show(error.message + (error.code === 'VOUCHER_INVALID' ? ' Đã gỡ mã. Bấm xem lại giá để cập nhật tổng.' : ''), true);
        } finally {
            button.disabled = false;
        }
    });
}

function tracking() {
    const form = find('[data-lookup]');
    const result = find('[data-order-result]');
    const button = form.querySelector('button');
    form.elements.code.value = new URLSearchParams(location.search).get('code') ?? '';
    form.addEventListener('submit', async event => {
        event.preventDefault();
        button.disabled = true;
        result.hidden = true;
        show('');
        try {
            const fields = Object.fromEntries(new FormData(form));
            const order = await api('./api/order-flow/cod/lookup', fields);
            fillOrder(find('[data-result-content]'), order);
            paymentButton(find('[data-result-content]'), order, fields.contact);
            if (['awaiting_payment','pending'].includes(order.status)) {
                const cancel = node('form');
                cancel.className = 'order-fields';
                const label = node('label','Lý do hủy đơn');
                const reason = node('input');
                reason.required = true;
                reason.maxLength = 500;
                const cancelButton = node('button','Gửi yêu cầu hủy');
                cancelButton.className = 'button button-primary';
                label.append(reason);
                cancel.append(label,cancelButton);
                cancel.addEventListener('submit', async event => {
                    event.preventDefault();
                    cancelButton.disabled = true;
                    try {
                        await api('./api/order-flow/cod/cancel',{ ...fields,reason:reason.value });
                        form.requestSubmit();
                    } catch (error) {
                        show(error.message,true);
                    } finally {
                        cancelButton.disabled = false;
                    }
                });
                find('[data-result-content]').append(cancel);
            }
            result.hidden = false;
        } catch (error) {
            show(error.message, true);
        } finally {
            button.disabled = false;
        }
    });
    button.disabled = false;
}

async function admin() {
    const login = find('[data-admin-login]');
    const section = find('[data-admin-section]');
    const detail = find('[data-admin-detail]');
    const confirm = find('[data-confirm-order]');
    let selected;

    function showLogin() {
        login.hidden = false;
        section.hidden = true;
        detail.hidden = true;
    }

    async function reload() {
        const orders = await api('./api/order-flow/admin/orders');
        const list = find('[data-admin-list]');
        list.replaceChildren();
        login.hidden = true;
        section.hidden = false;
        if (!orders.length) list.append(node('p', 'Chưa có đơn COD.'));
        for (const order of orders) {
            const row = node('div');
            row.className = 'order-line';
            row.append(node('p', `${order.code} · ${order.recipient} · ${formatPrice(order.total)}`));
            row.append(node('p', `${statuses[order.status]}${order.needsReminder ? ' · Đang chờ quá 24 giờ' : ''}`));
            const button = node('button', 'Xem đơn');
            button.className = 'button button-secondary';
            button.type = 'button';
            button.addEventListener('click', () => openOrder(order.code).catch(handleError));
            row.append(button);
            list.append(row);
        }
    }

    async function openOrder(code) {
        const order = await api('./api/order-flow/admin/orders/' + encodeURIComponent(code));
        selected = order.code;
        const content = detail.querySelector('[data-result-content]');
        fillOrder(content, order);
        content.append(node('p', `${order.recipient} · ${order.phone} · ${order.email}`));
        content.append(node('p', [order.address, order.ward, order.district, order.province].join(', ')));
        confirm.hidden = order.status !== 'pending';
        detail.hidden = false;
    }

    function handleError(error) {
        if (error.status === 401) showLogin();
        show(error.message, true);
    }

    login.addEventListener('submit', async event => {
        event.preventDefault();
        const button = login.querySelector('button');
        button.disabled = true;
        try {
            await api('./api/order-flow/admin/login', { password: login.elements.password.value });
            login.reset();
            show('');
            await reload();
        } catch (error) {
            handleError(error);
        } finally {
            button.disabled = false;
        }
    });
    confirm.addEventListener('click', async () => {
        const code = selected;
        confirm.disabled = true;
        try {
            await api('./api/order-flow/admin/orders/' + encodeURIComponent(code) + '/confirm', {});
            await reload();
            if (selected === code) await openOrder(code);
            show('Đã xác nhận đơn ' + code + '.');
        } catch (error) {
            handleError(error);
        } finally {
            confirm.disabled = false;
        }
    });
    find('[data-logout]').addEventListener('click', async () => {
        try {
            await api('./api/order-flow/admin/logout', {});
            show('');
            showLogin();
        } catch (error) {
            handleError(error);
        }
    });
    try {
        await reload();
    } catch (error) {
        if (error.status === 401) showLogin();
        else throw error;
    }
}

const pages = { checkout, tracking, admin };
Promise.resolve(pages[document.body.dataset.orderPage]?.()).catch(error => show(error.message, true));
