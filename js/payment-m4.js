import { action, api, find, node, notice } from './m4-ui.js';

const panel = find('[data-payment]');
const params = new URLSearchParams(location.search);
const id = params.get('id');
const ticket = params.get('ticket');
const candidate = sessionStorage.getItem('lenly-payment-return') ?? './track-order.html';
const back = /^\.\/(?:track-order|custom-m4)\.html(?:\?[^#]*)?$/.test(candidate) ? candidate : './track-order.html';
panel.append(node('p',id && ticket
    ? 'Đây là chế độ giả lập phục vụ kiểm thử. Không nhập thông tin thẻ hay chuyển tiền.'
    : 'Quay lại đơn để xem trạng thái đã được máy chủ đối chiếu.' ));
if (id && ticket) {
    for (const [outcome,text] of [['paid','Mô phỏng thành công'],['failed','Mô phỏng thất bại'],['cancelled','Mô phỏng hủy giao dịch']]) {
        panel.append(action(text,async ()=>{
            const result = await api('/payments/demo',{id,ticket,outcome});
            notice(result.refundPending ? 'Đã ghi nhận yêu cầu hoàn tiền.' : 'Đã ghi nhận kết quả thử.');
            location.assign(back);
        }));
    }
}
panel.append(node('p'),node('a','Quay lại đơn',{ href:back }));
