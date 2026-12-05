[English](vim-controls.md) | Tiếng Việt

> Đây là bản dịch của cộng đồng; bản tiếng Anh [vim-controls.md](vim-controls.md) là tài liệu tham chiếu mới nhất.

# Điều khiển Vim

Điều khiển Vim cung cấp khả năng chú thích Select và Pinpoint hoàn toàn bằng bàn phím, tùy chọn bật,
trong các ứng dụng plan và annotate.

## Mục tiêu

- Thêm một cài đặt chế độ Vim tùy chọn bật. Nó phải tắt theo mặc định.
- Cung cấp thêm một HUD thứ hai, cũng tùy chọn bật riêng, chỉ trực quan hóa các lệnh Vim
  đã được xử lý.
- Giữ nguyên mọi tương tác bằng con trỏ và bàn phím hiện có khi chế độ Vim
  tắt.
- Hỗ trợ điều hướng và chú thích bằng bàn phím trong cả Select và Pinpoint.
- Hỗ trợ tài liệu Markdown và HTML thô.
- Đưa các chú thích tạo bằng bàn phím qua cùng pipeline chú thích như
  các chú thích tạo bằng con trỏ.
- Biến cấu trúc ngữ nghĩa của tài liệu đã render — không phải tiêu điểm DOM — thành mô hình
  điều hướng chính.
- Dùng một đồ thị target ngữ nghĩa duy nhất cho Pinpoint bằng con trỏ và điều hướng bằng bàn phím.
- Bao phủ hành vi bằng kiểm thử tự động trên các tài liệu đại diện.

## Bất biến tương thích

1. Chế độ Vim bị tắt với mọi người dùng hiện có trừ khi họ bật tường minh
   nó.
2. Khi chế độ Vim tắt, không handler phím Vim nào được tiêu thụ hay thay đổi một
   phím không có phím bổ trợ.
3. Lệnh Vim không bao giờ chạy khi tiêu điểm nằm trong một ô nhập, textarea, vùng contenteditable,
   hộp thoại, trình soạn chú thích, bộ chọn label, trình sửa ảnh, hoặc một
   editor nhúng khác.
4. `Tab` và `Shift+Tab` giữ nguyên hành vi điều hướng tiêu điểm gốc.
5. Select bằng con trỏ, Pinpoint bằng con trỏ, giữ Alt, và chạm đúp Alt tiếp tục
   hoạt động như hiện nay.
6. Vùng chọn bằng bàn phím phải tạo cùng dữ liệu chú thích và DOM highlight
   như vùng chọn bằng con trỏ tương ứng.
7. Escape chỉ tháo lui trạng thái Vim/chú thích đang hoạt động trong cùng nhất.

## Tương tác dự kiến

### Mô hình điều hướng

`DOCUMENT → BLOCK → INLINE TARGET → TEXT → VISUAL SELECTION`

- Kích hoạt điều khiển Vim sẽ vào **BLOCK** tại block ngữ nghĩa gần
  viewport nhất: một đoạn văn, tiêu đề, mục danh sách, block code, bảng, và v.v.
- Khi trang ở trạng thái trung tính, tài liệu đã bật sẽ tự nhận tiêu điểm
  bàn phím. Từ phần chrome của app, `Escape` trả tiêu điểm về tài liệu;
  các editor và hộp thoại đang mở giữ quyền sở hữu phím đầu tiên.
- `j` / `k`: block tiếp theo hoặc trước đó; sau khi tinh chỉnh, sibling ngữ nghĩa
  tiếp theo hoặc trước đó (ví dụ, một hàng bảng, ô, hoặc target nội tuyến khác).
- `gg` / `G`: block đầu tiên hoặc cuối cùng.
- `l`: tinh chỉnh vào một target con; từ target sâu nhất, vào văn bản.
- `h`: quay lại target chứa nó.
- `v`: bắt đầu hoặc kết thúc chọn Visual theo ký tự.
- `V`: chọn toàn bộ block hiện tại; `j` / `k` mở rộng theo từng block.
- Trong văn bản, `h` / `l`, `w` / `b` / `e`, `0` / `$`, và `j` / `k` dùng chuyển động
  caret chính xác.
- `o`: hoán đổi đầu cố định và đầu di động của một vùng chọn.
- `Escape`: lùi ra đúng một cấp.

Phần tử tài liệu có thể sở hữu tiêu điểm bàn phím kỹ thuật, nhưng nó không bao giờ được vẽ
như target đang hoạt động. Không có HUD tùy chọn, BLOCK và INLINE dùng
lớp phủ Pinpoint hiện có, TEXT dùng caret, và VISUAL / VISUAL BLOCK dùng
vùng chọn của trình duyệt. Huy hiệu trạng thái nhỏ gọn báo BLOCK, INLINE, NORMAL,
VISUAL, VISUAL BLOCK, hoặc ACTION. Người dùng bật thêm **Vim HUD** sẽ nhận
hiệu ứng video trên tài liệu thật: một reticle bốn góc màu tím và
nhãn target quanh block ngữ nghĩa, caret, hoặc vùng chọn đang hoạt động, cộng với
bảng hiển thị lệnh lớn hơn ở góc dưới phải với các phím vừa xử lý, mức
điều hướng đang hoạt động, phương thức nhập, và mô tả hành động theo ngữ cảnh. Control **Key map**
hiển thị của HUD — hoặc `?` — mở rộng chính panel góc dưới phải đó thành một
bảng chú giải đầy đủ được nhóm theo các lệnh Document, Text, Select, Annotate, và Control. Nhóm
khớp với cấp điều hướng hiện tại được làm nổi bật để người học có thể
nhận biết khi nào `j` / `k` di chuyển theo block và khi nào theo dòng. HTML thô phản chiếu cùng
cách xử lý target bên trong iframe sandbox của nó trong khi dùng chung HUD phím và bản đồ phím của trang cha.

**Key panel** ở góc dưới phải được lưu độc lập và mặc định bật để
tương thích ngược. Control Hide của nó chỉ gỡ panel đó; reticle,
con trỏ, và điều hướng Vim vẫn hoạt động. Người dùng có thể khôi phục nó trong
**Settings → Vim**, hoặc nhấn `?` trong khi nó đang ẩn để tạm mở
bản đồ phím đầy đủ. Đóng bản đồ sẽ quay lại HUD chỉ có reticle.

Pinpoint bằng con trỏ và điều hướng bằng bàn phím phân giải qua cùng một đồ thị
chuẩn, nơi sở hữu danh tính target, phân cấp, nhãn, khoảng chú thích, và
các phần tử lớp phủ. Hàng bảng, ô, và định dạng nội tuyến vẫn tới được bằng bàn phím:
`l` vào một cấp, `j` / `k` di chuyển giữa các sibling, và `h` quay lại
target cha trước khi điều hướng theo block tiếp tục.

### Hành động

- `Enter`: dùng chế độ Markup, Comment, Redline, hoặc Label đang hoạt động.
- `Space`: mở thanh công cụ hành động chú thích hiện có.
- `c`: comment.
- `d`: redline/xóa.
- `m`: markup.
- `t`: label.
- `y`: sao chép.
- `Escape`: hủy một lớp.
- `?`: mở rộng hoặc thu gọn bản đồ phím HUD theo ngữ cảnh.

Hành động chú thích áp dụng cho target BLOCK/INLINE hoặc một khoảng VISUAL đang hoạt động.
Trong trạng thái văn bản NORMAL, trước hết tạo một khoảng bằng `v`; một caret đã thu gọn không
được tự động nâng thành toàn bộ block chứa nó.

## Kiến trúc

Tài liệu Markdown dùng một đồ thị target ngữ nghĩa chuẩn dùng chung cho Pinpoint bằng con trỏ
và điều hướng bằng bàn phím. Nó sở hữu thứ tự block, phân cấp, nhãn,
khoảng chú thích, và các phần tử lớp phủ. Vị trí văn bản được tuần tự hóa thành
ID block cộng một offset văn bản, nên trạng thái con trỏ và Visual sống sót qua các thay đổi DOM highlight
mà không giữ lại các node văn bản đã cũ.

Các khoảng tạo bằng bàn phím vào cùng pipeline `@plannotator/web-highlighter`
`fromRange()` như các vùng chọn bằng con trỏ. Block code và công thức giữ
các đường chú thích chuyên biệt của chúng. HTML thô giữ trạng thái khoảng và tiêu điểm của nó
bên trong iframe sandbox, rồi đăng qua cầu chú thích hiện có, đã xác thực nguồn.

Điều khiển Vim được lưu bằng cookie, tắt theo mặc định, và giới hạn trong tài liệu
đang có tiêu điểm. Không có listener phím chữ toàn cục nào được cài. Tắt cài đặt
sẽ gỡ bề mặt tiêu điểm của tài liệu và giữ nguyên hành vi hiện có.
Vim HUD được lưu bằng cookie độc lập, tắt theo mặc định, và chỉ ghi hoặc
render lệnh khi đang bật. Văn bản nhập vào trình soạn chú thích
không bị ghi lại cũng không hiển thị. Key panel của HUD được
lưu bằng cookie riêng, mặc định bật, và không bao giờ điều khiển reticle.

Cả hai control nằm trong panel **Settings → Vim** riêng của chúng. Panel Shortcuts
dành cho tham chiếu gán phím.

## Kiểm thử smoke UX

Ma trận hành trình người dùng và bản ghi lần chạy trên app thật mới nhất nằm trong
[`tests/manual/vim-ux-smoke.md`](../tests/manual/vim-ux-smoke.md). Nó bao phủ
phục hồi tiêu điểm, điều hướng theo cấu trúc và theo văn bản chính xác, mọi điểm vào của chú thích,
học HUD, hành vi sao chép, đua nhập nhanh, và khả năng tương thích với control gốc
trên Markdown và HTML thô trong sandbox.
