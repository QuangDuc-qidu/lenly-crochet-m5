import { action, api, areaChoices, createForm, field, find, formatMoney, getFields, labelFor, node, notice, safeAccountRedirect } from './m4-ui.js';

const profile = find('[data-account]');
const addressPanel = find('[data-addresses]');
const history = find('[data-history]');
const back = safeAccountRedirect(new URLSearchParams(location.search).get('returnTo'));

function authForm(register) {
    const form = createForm(async instance => {
        await api(register ? '/account/register' : '/account/login',getFields(instance));
        if (back) location.assign(back);
        else await reload();
    });
    if (register) field(form,'Họ tên','name',{ required:'',maxlength:100,autocomplete:'name' });
    field(form,'Email','email',{ type:'email',required:'',maxlength:254,autocomplete:'email' });
    field(form,'Mật khẩu','password',{ type:'password',required:'',minlength:register ? 10 : 1,
        maxlength:128,autocomplete:register ? 'new-password' : 'current-password' });
    form.append(action(register ? 'Tạo tài khoản' : 'Đăng nhập',null,true));
    const box = node('div',null,{ class:'order-line' });
    box.append(node('h2',register ? 'Đăng ký' : 'Đăng nhập'),form);
    return box;
}

async function reload() {
    const current = await api('/account').catch(error=>{ if (error.status !== 401) throw error; return null; });
    addressPanel.hidden = history.hidden = !current;
    if (!current) {
        profile.replaceChildren(authForm(false),authForm(true));
        return;
    }
    const edit = createForm(async form => {
        await api('/account/profile',getFields(form));
        notice('Đã lưu hồ sơ.');
        await reload();
    });
    field(edit,'Họ tên','name',{ value:current.name,required:'',maxlength:100 });
    edit.append(action('Lưu tên',null,true));
    profile.replaceChildren(node('h2',current.name),node('p',current.email),edit,action('Đăng xuất',async ()=>{
        await api('/account/logout',{});
        await reload();
    }),node('p'),node('a','Gửi yêu cầu đặt làm',{ href:'./custom-m4.html' }));

    const [addresses,areas,orders] = await Promise.all([
        api('/account/addresses'),api('/shipping-areas?method=sandbox'),api('/account/orders'),
    ]);
    const addressForm = createForm(async form => {
        await api('/account/addresses',getFields(form));
        await reload();
    });
    field(addressForm,'Người nhận','recipient',{ value:current.name,required:'',maxlength:100 });
    field(addressForm,'Số điện thoại','phone',{ type:'tel',required:'' });
    field(addressForm,'Vùng giao','areaId',{ choices:areaChoices(areas),required:'' });
    field(addressForm,'Địa chỉ','address',{ required:'',minlength:5,maxlength:250 });
    addressForm.append(action('Thêm địa chỉ',null,true));
    addressPanel.replaceChildren(node('h2','Sổ địa chỉ'),addressForm);
    for (const address of addresses) {
        const box = node('div',null,{ class:'order-line' });
        box.append(node('p',address.recipient + ' · ' + address.phone + ' · ' + address.address),
            action('Xóa địa chỉ',async ()=>{
                await api('/account/addresses/remove',{ id:address.id });
                await reload();
            }));
        addressPanel.append(box);
    }
    history.replaceChildren(node('h2','Lịch sử mua hàng'));
    if (!orders.length) history.append(node('p','Chưa có đơn mua hàng.'));
    for (const order of orders) {
        const box = node('div',null,{ class:'order-line' });
        box.append(node('p',[order.code,labelFor(order.status),labelFor(order.paymentStatus),formatMoney(order.total)].join(' · ')));
        box.append(node('a','Tra cứu đơn',{ href:'./track-order.html?code=' + encodeURIComponent(order.code) }));
        if (['pending','awaiting_payment'].includes(order.status)) {
            const form = createForm(async instance=>{
                const data = getFields(instance);
                await api('/account/orders/' + encodeURIComponent(order.code) + '/cancel',data);
                await reload();
            });
            field(form,'Lý do hủy','reason',{ required:'',maxlength:500 });
            form.append(action('Hủy đơn',null,true));
            box.append(form);
        }
        history.append(box);
    }
}

reload().catch(error=>notice(error.message,true));
