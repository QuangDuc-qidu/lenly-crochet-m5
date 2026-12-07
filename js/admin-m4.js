import { action, api, createForm, field, find, formatMoney, formatTime, getFields, labelFor, node, notice } from './m4-ui.js';

const login = find('[data-admin-login]');
const menu = find('[data-admin-sections]');
const panel = find('[data-admin-work]');
const sections = {
    dashboard:'Thống kê', orders:'Đơn mua sẵn', custom:'Yêu cầu đặt làm', categories:'Danh mục',
    products:'Sản phẩm', variants:'Biến thể và tồn', gifts:'Mẫu bộ quà', vouchers:'Voucher',
    promotions:'Khuyến mãi', shipping:'Phí giao', users:'Người dùng', refunds:'Hoàn tiền',
};
const labels = {
    id:'Mã', name:'Tên', categoryId:'Mã danh mục', description:'Mô tả', image:'Đường dẫn ảnh',
    material:'Chất liệu', displayOrder:'Thứ tự', customEnabled:'Nhận đặt làm', isActive:'Đang bật',
    productId:'Mã sản phẩm', color:'Màu', size:'Kích thước', price:'Giá', stock:'Số lượng thực tế',
    code:'Mã voucher', kind:'Loại voucher', amount:'Mức giảm', minimum:'Tiền hàng tối thiểu',
    maxUses:'Số lượt tối đa', maxDiscount:'Số tiền giảm tối đa', startsAt:'Bắt đầu', endsAt:'Hết hạn',
    returnOnCustomerCancel:'Trả lượt khi khách tự hủy', percent:'Phần trăm',
    combinable:'Kết hợp voucher', province:'Tỉnh/thành', district:'Quận/huyện', ward:'Phường/xã',
    fee:'Phí giao', zone:'Loại vùng', codEnabled:'Cho phép COD', role:'Quyền người dùng',
};
const numeric = new Set(['displayOrder','price','stock','amount','minimum','maxUses','maxDiscount','percent','fee']);
const checks = new Set(['customEnabled','isActive','returnOnCustomerCancel','combinable','codEnabled']);
const definitions = {
    categories:['id','name'], products:['id','categoryId','name','description','image','material','displayOrder','customEnabled','isActive'],
    variants:['id','productId','name','color','size','price','stock','isActive'], gifts:['id','name','isActive'],
    vouchers:['code','kind','amount','minimum','maxUses','maxDiscount','categoryId','productId','startsAt','endsAt','returnOnCustomerCancel','isActive'],
    promotions:['productId','percent','startsAt','endsAt','combinable','isActive'],
    shipping:['id','province','district','ward','zone','fee','isActive','codEnabled'],
    users:['role','isActive'],
};
const required = new Set(['id','name','description','categoryId','image','displayOrder','productId','price','stock','code','amount','maxUses','percent','province','district','ward','fee']);
const choices = {
    kind:[['fixed','Số tiền cố định'],['percent','Phần trăm']],
    zone:[['inner','Nội thành'],['outer','Ngoại thành'],['other','Tỉnh khác']],
    role:[['customer','Khách hàng'],['admin','Quản trị']],
};
const sourceName = key => key.replace(/[A-Z]/g, char=>'_' + char.toLowerCase());
const sectionPath = section => '/admin/manage/' + section;
const ordersPath = code => '/admin/orders/' + encodeURIComponent(code);
const customPath = id => '/admin/custom/' + encodeURIComponent(id);

function fill(container, content) {
    container.replaceChildren(...content);
    container.hidden = false;
}

function loginView() {
    menu.hidden = panel.hidden = true;
    const form = createForm(async instance=>{
        await api('/admin/login',getFields(instance));
        await browse('dashboard');
    });
    field(form,'Mật khẩu quản trị','password',{ type:'password',required:'',autocomplete:'current-password' });
    form.append(action('Đăng nhập quản trị',null,true));
    fill(login,[node('h2','Đăng nhập quản trị'),form,node('a','Đăng nhập bằng tài khoản người dùng',{href:'./account-m4.html'})]);
}

function valueFor(row,key) {
    if (key === 'stock') return row?.stock_quantity;
    if (key === 'isActive') return row?.is_active ?? row?.active ?? row?.enabled ?? true;
    if (key === 'codEnabled' || key === 'combinable') return row?.[sourceName(key)] ?? true;
    const value = row?.[sourceName(key)];
    if (key.endsWith('At') && value) {
        const date = new Date(value);
        return new Date(+date - date.getTimezoneOffset()*60000).toISOString().slice(0,16);
    }
    return value;
}

function editor(section,row,catalog) {
    const form = createForm(async instance=>{
        const data = getFields(instance);
        for (const key of definitions[section]) {
            if (numeric.has(key)) data[key] = data[key] === '' ? null : Number(data[key]);
            if (checks.has(key)) data[key] = instance.elements[key].checked;
            if (key.endsWith('At') && data[key]) data[key] = new Date(data[key]).toISOString();
        }
        if (row?.id && !data.id) data.id = row.id;
        if (section === 'gifts') data.items = [...instance.querySelectorAll('[data-gift-variant]')]
            .filter(input=>input.value !== '')
            .map(input=>({ variantId:input.dataset.giftVariant, quantity:Number(input.value) }));
        await api(sectionPath(section),data);
        await browse(section);
        notice('Đã lưu thay đổi.');
    });
    for (const key of definitions[section]) {
        const type = checks.has(key) ? 'checkbox' : numeric.has(key) ? 'number'
            : key.endsWith('At') ? 'datetime-local' : key === 'description' ? 'textarea' : 'text';
        const optionalScope = section === 'vouchers' && ['categoryId','productId'].includes(key);
        field(form,labels[key],key,{ type,value:valueFor(row,key),choices:choices[key],
            ...(required.has(key) && !optionalScope ? {required:''} : {}),
            ...(numeric.has(key) ? {min:0,step:1} : {}),
            ...(section === 'vouchers' && key === 'endsAt' ? {required:''} : {}),
            ...(row && ['id','code'].includes(key) ? {readonly:''} : {}),
        });
    }
    if (section === 'gifts') {
        form.append(node('p','Để trống nếu biến thể không thuộc mẫu. Nhập 0 để cho phép thay thế. Nhập từ 1 để thêm sẵn vào bộ.'));
        const quantities = new Map((row?.items ?? []).map(item=>[item.variantId,item.quantity]));
        for (const variant of catalog) {
            const input = field(form,variant.product_id + ' · ' + variant.name,variant.id,
                {type:'number',min:0,max:99,value:quantities.get(variant.id)});
            input.dataset.giftVariant = variant.id;
        }
    }
    form.append(action('Lưu',null,true));
    return form;
}

async function manage(section) {
    const rows = await api(sectionPath(section));
    if (section === 'dashboard') {
        panel.append(node('p','Doanh thu thực thu: ' + formatMoney(rows.revenue)),
            node('p','Đơn: ' + rows.orders + ' · Khách: ' + rows.customers),
            node('p','Món chờ giao: ' + (Number(rows.waiting_ready) + Number(rows.waiting_custom))));
        const products = node('ul');
        for (const item of rows.best_sellers) products.append(node('li',item.product_name + ' · ' + item.quantity));
        panel.append(node('h3','Bán chạy'),products);
        return;
    }
    if (section === 'refunds') {
        for (const item of rows) {
            const box = node('div',null,{class:'order-line'});
            box.append(node('p', [item.code ?? item.custom_request_id,formatMoney(item.amount),labelFor(item.status),item.reason].join(' · ')),
                node('p',[item.method,formatTime(item.due_at)].join(' · ')));
            if (item.status !== 'refunded') {
                const form = createForm(async instance=>{
                    await api(sectionPath(section),{ id:item.id,...getFields(instance) });
                    await browse(section);
                });
                const results = item.status === 'refunding'
                    ? [['refunded','Đã hoàn tiền'],['refund_failed','Hoàn tiền thất bại']]
                    : [['refunding','Đã gửi yêu cầu hoàn cho bên thanh toán']];
                field(form,'Kết quả xử lý','action',{ choices:results });
                field(form,'Mã tham chiếu hoặc lý do','reference',{ required:'',maxlength:250 });
                form.append(action('Lưu kết quả hoàn',null,true));
                box.append(form);
            }
            panel.append(box);
        }
        return;
    }
    const catalog = section === 'gifts' ? await api(sectionPath('variants')) : [];
    if (section !== 'users') {
        const create = node('details');
        create.append(node('summary','Thêm mới'),editor(section,null,catalog));
        panel.append(create);
    }
    const rowList = node('div');
    const showRows = items => {
        rowList.replaceChildren();
        for (const row of items) {
            const entry = node('details',null,{class:'order-line'});
            entry.append(node('summary',[row.code ?? row.id,row.name ?? row.email ?? row.product_id ?? row.zone].filter(Boolean).join(' · ')),
                editor(section,row,catalog));
            rowList.append(entry);
        }
    };
    if (section === 'users') {
        const search = createForm(async form=>{
            const data = await api(sectionPath('users') + '?q=' + encodeURIComponent(getFields(form).q));
            showRows(data);
        });
        field(search,'Tìm theo tên hoặc email','q',{maxlength:100});
        search.append(action('Tìm',null,true));
        panel.append(search);
    }
    showRows(rows);
    panel.append(rowList);
}

async function readyDetail(code) {
    const order = await api(ordersPath(code));
    const detail = node('div',null,{class:'order-line'});
    const lines = node('ul');
    for (const item of order.singleItems ?? order.items) lines.append(node('li',item.productName + ' × ' + item.quantity));
    for (const gift of order.giftSets ?? []) {
        lines.append(node('li',gift.name + ' × ' + gift.setQuantity + ' bộ · ' + gift.items.map(i=>i.productName + ' × ' + i.quantity).join(', ')));
    }
    detail.append(node('h3',code),node('p',[order.recipient,order.phone,order.address,order.ward,order.district,order.province].join(' · ')),lines,
        node('p',[labelFor(order.status),labelFor(order.paymentStatus),formatMoney(order.total)].join(' · ')));
    if (order.status === 'pending') detail.append(action('Xác nhận đơn',async ()=>{
        await api(ordersPath(code) + '/confirm',{});
        await browse('orders',code);
    }));
    const next = {
        awaiting_payment:['cancelled'],pending:['cancelled'],confirmed:['preparing','cancelled'],
        preparing:['shipping','cancelled'],shipping:['completed','delivery_failed'],
        delivery_failed:['shipping','cancelled','return_stock'],cancelled:['return_stock'],
    }[order.status];
    if (next?.length) {
        const form = createForm(async instance=>{
            const data = getFields(instance);
            for (const name of ['collected','customerAgreed','customerCancelled','checked','customerFault','customerNotified']) {
                data[name] = instance.elements[name]?.checked ?? false;
            }
            if (data.returnCost) data.returnCost = Number(data.returnCost);
            else delete data.returnCost;
            data.redeliveryFee = Number(data.redeliveryFee || 0);
            if (data.agreedAt) data.agreedAt = new Date(data.agreedAt).toISOString();
            await api(ordersPath(code) + '/status',data);
            await browse('orders',code);
        });
        field(form,'Trạng thái','action',{choices:next.map(value=>[value,labelFor(value)])});
        field(form,'Lý do hoặc ghi chú','reason',{ maxlength:500 });
        field(form,'Do khách yêu cầu hủy','customerCancelled',{type:'checkbox'});
        if (order.status === 'shipping') field(form,'Xác nhận đã thu tiền','collected',{type:'checkbox'});
        else form.append(node('input',null,{name:'collected',type:'checkbox',hidden:''}));
        if (order.status === 'delivery_failed') {
            field(form,'Khách đồng ý giao lại','customerAgreed',{type:'checkbox'});
            field(form,'Khách đồng ý lúc','agreedAt',{type:'datetime-local'});
            field(form,'Phí giao lại','redeliveryFee',{type:'number',min:0});
            field(form,'Lỗi khách đã xác minh','customerFault',{type:'checkbox'});
            field(form,'Đã thông báo khoản khấu trừ','customerNotified',{type:'checkbox'});
            field(form,'Chi phí giao và hoàn thực tế','returnCost',{type:'number',min:0});
        } else form.append(node('input',null,{name:'customerAgreed',type:'checkbox',hidden:''}));
        if (next.includes('return_stock')) field(form,'Đã kiểm hàng hoàn và có thể bán lại','checked',{type:'checkbox'});
        else form.append(node('input',null,{name:'checked',type:'checkbox',hidden:''}));
        form.append(action('Lưu trạng thái',null,true));
        detail.append(form);
    }
    const events = node('ul');
    for (const event of order.events ?? []) events.append(node('li',[formatTime(event.at),labelFor(event.event),event.actor,event.details?.reason].filter(Boolean).join(' · ')));
    detail.append(node('h3','Lịch sử đơn'),events);
    panel.append(detail);
}

async function customDetail(id) {
    const data = await api(customPath(id));
    const { request,quotes,order,attachments,events } = data;
    const block = node('div',null,{ class:'order-line' });
    block.append(node('h3',request.details.subject + ' · ' + request.kind),
        node('p',[request.details.color,request.details.size,'Số lượng ' + request.quantity,labelFor(request.status)].filter(Boolean).join(' · ')),
        node('p','Ngày khách muốn nhận: ' + request.requested_date.slice(0,10)),node('p',request.details.note));
    for (const image of attachments) block.append(node('a','Ảnh tham khảo',{ href:'./api/order-flow' + customPath(id) + '/images/' + image.id,
        rel:'noopener',target:'_blank' }));
    if (['review','needs_info','quoted'].includes(request.status)) {
        const form = createForm(async instance=>{
            const payload = getFields(instance);
            payload.unitPrice = Number(payload.unitPrice);
            await api(customPath(id) + '/review',payload);
            await browse('custom',id);
        });
        field(form,'Phản hồi','action',{choices:[['quote',request.kind === 'F12' ? 'Xác nhận nhận làm' : 'Gửi báo giá'],
            ['needs_info','Cần bổ sung'],['rejected','Từ chối']]});
        field(form,'Ngày shop dự kiến','promisedDate',{type:'date'});
        field(form,'Đơn giá cho F13','unitPrice',{type:'number',min:1000});
        field(form,'Ghi chú hoặc lý do','note',{type:'textarea',maxlength:1000});
        form.append(action('Gửi phản hồi',null,true));
        block.append(form);
    }
    if (order) {
        block.append(node('p',[labelFor(order.status),labelFor(order.payment_status),'Đã thu ' + formatMoney(order.paid_amount),
            'Còn ' + formatMoney(order.remaining),'Dự kiến ' + order.promised_date].join(' · ')));
        const next = {awaiting_deposit:['cancelled'],queued:['crafting','reschedule','cancelled'],
            crafting:['packed','reschedule','cancelled'],packed:['shipping','reschedule','cancelled'],
            shipping:['completed','delivery_failed'],delivery_failed:['shipping','cancelled']}[order.status];
        if (next) {
            const form = createForm(async instance=>{
                const data = getFields(instance);
                for (const key of ['collected','customerAgreed']) data[key] = instance.elements[key].checked;
                await api(customPath(id) + '/progress',data);
                await browse('custom',id);
            });
            field(form,'Tiến độ','action',{choices:next.map(value=>[value,labelFor(value)])});
            field(form,'Ngày dự kiến mới','promisedDate',{type:'date'});
            field(form,'Ghi chú hoặc lý do','note',{maxlength:1000});
            field(form,'Đã nhận đủ tiền còn lại','collected',{type:'checkbox'});
            field(form,'Nguyên nhân hủy đã xác minh','cause',{choices:[
                ['','Chọn nếu hủy đơn đã thu tiền'],['shop','Lỗi shop'],['customer','Khách đổi ý hoặc từ chối nhận'],
                ['carrier','Lỗi đơn vị vận chuyển'],
            ]});
            field(form,'Khách đồng ý giao lại','customerAgreed',{type:'checkbox'});
            form.append(action('Cập nhật tiến độ',null,true));
            block.append(form);
        }
    }
    const history = node('ul');
    for (const quote of quotes) history.append(node('li',
        ['Báo giá v' + quote.version,labelFor(quote.status),formatMoney(quote.subtotal + quote.shipping_fee),formatTime(quote.expires_at)].join(' · ')));
    for (const event of events) history.append(node('li',[formatTime(event.occurred_at),labelFor(event.event),event.details?.note].filter(Boolean).join(' · ')));
    block.append(node('h3','Lịch sử'),history);
    panel.append(block);
}

async function browse(section,id) {
    try {
        fill(panel,[node('h2',sections[section])]);
        if (section === 'orders') {
            const rows = await api('/admin/orders');
            for (const item of rows) panel.append(action([item.code,labelFor(item.status),formatMoney(item.total)].join(' · '),()=>browse('orders',item.code)));
            if (id) await readyDetail(id);
        } else if (section === 'custom') {
            const rows = await api('/admin/custom');
            for (const item of rows) panel.append(action([item.subject,item.kind,labelFor(item.order_status ?? item.status)].join(' · '),()=>browse('custom',item.id)));
            if (id) await customDetail(id);
        } else await manage(section);
        login.hidden = true;
        menu.hidden = false;
    } catch (error) {
        if (error.status === 401) loginView();
        else throw error;
    }
}

for (const [section,title] of Object.entries(sections)) menu.append(action(title,()=>browse(section)));
menu.append(action('Đăng xuất',async ()=>{
    await api('/admin/logout',{});
    loginView();
}));
browse('dashboard').catch(error=>notice(error.message,true));
