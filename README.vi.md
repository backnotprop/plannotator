<p align="center">
  <img src=".github/assets/banner.webp" alt="Plannotator" width="640" />
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | Tiếng Việt
</p>

<p align="center">
  <sub>Đây là bản dịch của cộng đồng; bản <a href="README.md">README</a> tiếng Anh là tài liệu tham chiếu mới nhất.</sub>
</p>

<p align="center">
  <strong>Mọi thứ bạn cần để chú thích và luôn theo sát các agent của mình</strong><br/>
  <strong>Inbox Surface • Artifacts • Code Review</strong><br/>
  <sub>Chú thích kế hoạch, đặc tả, markdown, HTML và các artifact tương tác khác. Rà soát diff và PR. Gửi phản hồi cho agent của bạn.</sub>
</p>

<p align="center">
  <img src=".github/assets/icons/amp.svg" alt="Amp" title="Amp" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/claude.svg" alt="Claude Code" title="Claude Code" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/codex.png" alt="Codex" title="Codex" height="28" />&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/icons/copilot-dark.svg" />
    <img src=".github/assets/icons/copilot-light.svg" alt="Copilot CLI" title="Copilot CLI" height="28" />
  </picture>&nbsp;&nbsp;
  <img src=".github/assets/icons/droid.png" alt="Droid" title="Droid" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/gemini.png" alt="Gemini CLI" title="Gemini CLI" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/kiro.svg" alt="Kiro" title="Kiro" height="28" />&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/icons/opencode-dark.svg" />
    <img src=".github/assets/icons/opencode-light.svg" alt="OpenCode" title="OpenCode" height="28" />
  </picture>&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/icons/pi-dark.svg" />
    <img src=".github/assets/icons/pi-light.svg" alt="Pi" title="Pi" height="28" />
  </picture>
</p>

<p align="center">
  <a href="#plannotator-inbox">Plannotator Inbox</a> · <a href="https://plannotator.ai/">Trang chính thức</a> · <a href="https://plannotator.ai/code-review">Code Review</a> · <a href="https://github.com/plannotator/effective-html">Visual HTML Skills</a> · <a href="#herdr-annotate-plannotator-trong-terminal">Herdr Annotate</a> · <a href="https://www.youtube.com/watch?v=a_AT7cEN_9I">(Legacy) Plan Mode</a>
</p>

# Plannotator

**⭐️ MỚI:** [Plannotator Inbox](https://plannotator.ai/inbox/): một hộp thư quyết định là lớp rà soát còn thiếu giữa bạn và công việc đa agent. Nó đưa lên bề mặt các quyết định, prototype, biến thể, kế hoạch và mọi thứ bạn cần để luôn nắm bắt tình hình. Hoạt động với mọi coding agent và trợ lý cá nhân.

Plannotator là một giao diện rà soát chạy cục bộ trên trình duyệt dành cho các coding agent AI: Claude Code, Codex, Copilot CLI, Gemini CLI, OpenCode, Kiro, Droid, Amp, DeepSeek Harness, ZCode và Pi. Plannotator Inbox cũng hoạt động với các trợ lý cá nhân (Grok Bot, Muse, Hermes, OpenClaw).

**Nó cắm thẳng vào agent của bạn** thông qua plugin, hook và lệnh. Khi agent đề xuất một quyết định, một kế hoạch, một bản html, hoặc khi nó làm xong việc, ứng dụng mở trong trình duyệt của bạn và bạn đánh dấu, bình luận, rồi gửi phản hồi trực tiếp cho agent để nó xử lý.

<table>
<tr>
<td width="40%" valign="middle">

### Rà soát tài liệu, kế hoạch và tin nhắn của agent

Chú thích kế hoạch, đặc tả, tin nhắn, html, rồi gửi phản hồi cho agent của bạn.

</td>
<td width="60%">

<img src=".github/assets/annotate.webp" alt="Giao diện Annotate với các chú thích ngay trong văn bản" width="100%" />

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### Code Review

Rà soát các thay đổi cục bộ hoặc PR từ xa. Bình luận trên diff, gợi ý code. Bình luận của bạn được gửi lại cho agent. Hoạt động với Git, GitButler, Jujutsu (`jj`), Perforce (`p4`), GitHub và GitLab.

Với một thay đổi lớn, hãy bắt đầu bằng [guided review](https://plannotator.ai/code-review#guided-review): một agent sắp xếp diff thành các chương, phần quan trọng nhất lên trước.

</td>
<td width="60%">

<img src=".github/assets/review.webp" alt="Code review với cây thư mục và diff song song" width="100%" />

</td>
</tr>
</table>

## Plannotator Inbox

<p align="center">
  <a href="https://plannotator.ai/inbox/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.webp" />
      <img src=".github/assets/inbox-light.webp" alt="Plannotator Inbox - một hộp thư quyết định trên máy tính và điện thoại: các thread từ nhiều agent được nhóm theo nhu cầu của từng agent, một câu hỏi với các lựa chọn bằng hình ảnh mở cạnh danh sách, và một câu hỏi kèm biểu đồ trên điện thoại" width="720" />
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://plannotator.ai/assets/inbox-film.mp4"><strong>Xem demo</strong></a> · <a href="https://plannotator.ai/inbox/">Tìm hiểu thêm về Inbox</a> · <a href="https://plannotator.ai/docs/reference/inbox/">Tài liệu</a>
</p>

Plannotator Inbox là một hộp thư quyết định cho AI, một cửa sổ cục bộ duy nhất, nơi các agent để lại cho bạn tin nhắn, câu hỏi, tệp và guided review trong khi chúng tiếp tục làm việc. Trả lời một câu hỏi bằng một cú nhấp, chú thích một tệp, và nhấn Send khi bạn sẵn sàng. Không có gì giữ phiên agent mở trong lúc bạn làm việc, và câu trả lời của bạn quay lại đúng phiên đã hỏi.

```
plannotator inbox
```

Claude Code, Pi và OpenCode kết nối thông qua plugin của Plannotator, và câu trả lời của bạn đến như lượt tiếp theo của chúng. Mọi agent khác kết nối qua MCP bằng `plannotator inbox mcp`, và `plannotator inbox --help` là hướng dẫn mà agent đọc.

## Herdr Annotate: Plannotator trong Terminal

<p align="center">
  <a href="https://github.com/plannotator/herdr-annotate">
    <img src=".github/assets/herdr-annotate-banner.svg" alt="Herdr Annotate" width="300" align="middle" />
  </a>
  &nbsp;&nbsp;
  <img src=".github/assets/herdr-annotate.png" alt="Plannotator TUI đang chú thích một thư mục markdown trong terminal" width="480" align="middle" />
</p>

[Herdr Annotate](https://github.com/plannotator/herdr-annotate) mang phong cách rà soát của Plannotator vào terminal: chú thích văn bản trong terminal, rà soát toàn bộ tài liệu Markdown và câu trả lời của coding agent ngay trong [Herdr](https://herdr.dev), rồi gửi phản hồi thẳng lại cho agent như tin nhắn tiếp theo của nó. Hoạt động với các câu trả lời của Claude Code, Codex, Pi, Copilot CLI và Droid. Các chú thích được lưu trong thư mục dữ liệu của Plannotator, nên rà soát ở terminal và rà soát trong app cộng dồn với nhau.

```
herdr plugin install plannotator/herdr-annotate
```

Muốn dùng độc lập? [Plannotator TUI](https://github.com/plannotator/plannotator-tui) đảm nhiệm phần rà soát tài liệu và chạy mà không cần Herdr: `brew install plannotator/tap/plannotator-tui`.

## Artifact HTML, site trực tiếp và guided review

<table>
<tr>
<td width="40%" valign="middle">

### Chú thích artifact HTML và site trực tiếp

Chú thích các tệp HTML đã render, hoặc bất kỳ site nào đang chạy trên máy của bạn. Một địa chỉ cục bộ mở app của bạn trực tiếp qua proxy cục bộ: bạn bình luận trên trang thật, và hot reload vẫn hoạt động.

`plannotator annotate http://localhost:5173`

</td>
<td width="60%">

<img src=".github/assets/html.webp" alt="Đang chú thích một artifact HTML đã render" width="100%" />

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### Guided review

Trong code review, nhấn **Guide** (hoặc `Cmd/Ctrl+Shift+G`) và một agent sẽ sắp xếp diff thành các chương: phần cốt lõi của thay đổi trước, rồi đến các hệ quả của nó, sau cùng là phần kết dính. Mỗi chương đặt một đoạn tổng quan ngắn cạnh diff thật. Bình luận bạn để lại ở đó được gửi lại cho agent cùng với phần còn lại của bài rà soát. [Tìm hiểu thêm về guided review](https://plannotator.ai/code-review#guided-review)

</td>
<td width="60%">

<img src=".github/assets/guided-review.webp" alt="Một chương guided review: tổng quan thay đổi ở bên trái, diff có thể chú thích ở bên phải" width="100%" />

</td>
</tr>
</table>

---

## Các lệnh

<sub>Trên Codex, thay các slash command bằng `!plannotator …` (ví dụ `!plannotator review`) hoặc các skill `$plannotator-*`.</sub>

### Annotate

```
/plannotator-annotate README.md                  # Local markdown file
/plannotator-annotate src/                       # Browse and annotate files in a folder
/plannotator-annotate https://docs.rs/…          # Fetch and annotate any URL
/plannotator-annotate report.html --render-html  # Render HTML as-is instead of converting
/plannotator-last                                # Annotate the agent's last message
```

Cần một tài liệu thực tế để thử? Sao chép [mẫu tài liệu yêu cầu sản phẩm và ví dụ đã điền](https://docs.plannotator.ai/templates/product-requirements-document) dưới dạng Markdown.

### Code review

```
/plannotator-review                    # Review uncommitted changes
/plannotator-review <github-pr-url>    # Review a GitHub pull request
/plannotator-review <gitlab-mr-url>    # Review a GitLab merge request
plannotator review --gitbutler         # Review an active GitButler workspace
plannotator review --patch-file reading.diff # Review a static caller-supplied unified diff
```

Người dùng GitButler có thể rà soát toàn bộ workspace, một stack, hoặc một lớp branch. Xem [hướng dẫn quy trình GitButler](https://docs.plannotator.ai/open-source/workflows/gitbutler).

### Plan mode

Không cần lệnh nào. Plan mode được nối qua hook của từng harness. Mỗi khi agent của bạn tạo một kế hoạch, giao diện rà soát markdown sẽ mở cho bạn.

### CLI

```
plannotator sessions                   # List active Plannotator sessions
plannotator sessions --open 1          # Reopen a session in the browser
plannotator archive                    # Browse saved plan decisions read-only
```

---

## AI tích hợp sẵn

Hỏi AI về bất cứ thứ gì bạn đang rà soát, hoặc khởi chạy các bài rà soát bằng AI để đăng bình luận lên diff.

---

## Chia sẻ

Gửi một kế hoạch dưới dạng liên kết. Đồng đội chú thích lên đó, và bạn nhập phản hồi của họ về cho agent của mình.

Các lượt chia sẻ nhỏ nằm ngay trong liên kết. Các lượt lớn được mã hóa trước khi tải lên và hết hạn sau 7 ngày. Bất kỳ ai có liên kết đầy đủ đều đọc được. Tắt chia sẻ bằng `PLANNOTATOR_SHARE=disabled`. [Cách chia sẻ hoạt động](https://docs.plannotator.ai/open-source/workflows/sharing)

<p align="center">
  <a href="https://plannotator.ai/workspaces">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/workspaces-dark.png" />
      <img src=".github/assets/workspaces-light.png" alt="Plannotator Workspaces: nhiều con trỏ cùng làm việc trong một không gian chung" width="720" />
    </picture>
  </a>
</p>

<p align="center">
  Dành cho nhóm: <a href="https://plannotator.ai/workspaces"><strong>tham gia danh sách chờ Workspaces</strong></a>
</p>

---

## Cài đặt

Một installer bao quát gần như mọi agent. Nó cài binary `plannotator`, tự động phát hiện các agent đã cài trên máy bạn, và cấu hình hook, skill cùng slash command cho từng agent:

```bash
# macOS / Linux / WSL
curl -fsSL https://plannotator.ai/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://plannotator.ai/install.ps1 | iex
```

Installer tải binary từ GitHub Releases. Một bản cài đầy đủ còn có thể liên hệ GitHub để phân giải bản phát hành và các tệp của agent, và npm cho Pi hoặc một số skill bổ sung được chọn. Ghim `--version` chỉ bỏ qua bước phân giải bản phát hành qua GitHub API, không bỏ qua việc tải bản phát hành. Xem [chính sách quyền riêng tư](https://plannotator.ai/privacy) để biết đầy đủ các ranh giới mạng.

Chỉ muốn binary, không gì khác? Truyền `--minimal` (hoặc export `PLANNOTATOR_MINIMAL=1`) để chỉ cài binary `plannotator` vào `~/.local/bin`, bỏ qua mọi skill, hook, slash command và cấu hình theo agent:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --minimal
```

Sau đó hoàn tất bước dành cho agent của bạn:

| Agent | Sau khi chạy installer | Chi tiết |
|---|---|---|
| **Amp** | Sao chép [`plannotator.ts`](apps/amp-plugin/plannotator.ts) vào `~/.config/amp/plugins/`, rồi `thread: reload configuration`. Các workflow nằm trong command palette. | [README](apps/amp-plugin/README.md) |
| **Claude Code** | `/plugin marketplace add backnotprop/plannotator`, rồi `/plugin install plannotator@plannotator`. Khởi động lại Claude Code. | [README](apps/hook/README.md) |
| **Codex** | Không cần làm gì. Plan review được bật tự động qua `Stop` hook thử nghiệm của Codex (macOS/Linux/WSL; trên Windows gốc, hook của Codex đang thử nghiệm và installer in ra các bước cài đặt thủ công). Đã gồm các skill `$plannotator-review`, `$plannotator-annotate` và `$plannotator-last`. Cũng có một plugin Codex với cùng các skill đó (`codex plugin marketplace add backnotprop/plannotator`, rồi `codex plugin add plannotator@plannotator`); nó chỉ thêm skill và cần lệnh `plannotator` từ installer ở trên. | [README](apps/codex/README.md) |
| **Copilot CLI** | `/plugin marketplace add backnotprop/plannotator`, rồi `/plugin install plannotator-copilot@plannotator`. Khởi động lại. Plan review kích hoạt trong plan mode (`Shift+Tab`). | [README](apps/copilot/README.md) |
| **DeepSeek Harness** | Thêm `@plannotator/dsh` trên trang Plugins của DSH, hoặc chạy `dsh plugin --profile <profile> add @plannotator/dsh`. Plan review mở khi `exit_plan_mode`. Plugin thêm `/plannotator-review`, `/plannotator-annotate` và `/plannotator-last`, các lệnh này mở mà không chặn phiên làm việc. | [README](apps/dsh-plugin/README.md) |
| **Droid** | `droid plugin marketplace add https://github.com/backnotprop/plannotator`, rồi `droid plugin install plannotator@plannotator`. Chỉ có lệnh, chưa chặn được kế hoạch. | [README](apps/droid-plugin/README.md) |
| **Gemini CLI** | Không cần làm gì. Hook, policy và slash command được cấu hình tự động. Yêu cầu Gemini CLI 0.36.0+. | [README](apps/gemini/README.md) |
| **Kiro CLI** | Không cần làm gì. Skill và một agent mẫu được cài tự động. Thử `kiro-cli chat --agent plannotator`. | [README](apps/kiro-cli/README.md) |
| **OpenCode** | Thêm `"plugin": ["@plannotator/opencode@latest"]` vào `opencode.json`. Khởi động lại OpenCode. | [README](apps/opencode-plugin/README.md) |
| **Pi** | Bỏ qua installer. Chỉ cần `pi install npm:@plannotator/pi-extension`. Khởi động Pi với `--plan`, hoặc bật/tắt bằng `/plannotator-plan-mode`. | [README](apps/pi-extension/README.md) |
| **T3 Code** | Với các thread Claude trong T3: chạy `plannotator t3 --help` và làm theo hai bước của nó (đăng nhập T3 một lần, thêm mục MCP `--t3`). Câu trả lời trong Inbox của bạn sau đó đến trong thread dưới dạng các lượt mới. Các thread Codex trong T3 cũng nhận được khi T3 chạy trên cùng một máy, không cần cài thêm gì. | [README](packages/t3-code/README.md) |
| **ZCode** | Không cần làm gì. Installer ghi các lệnh, bốn hook (plan review, ngữ cảnh lập kế hoạch, nhắc compact, cache Stop) và máy chủ MCP Inbox vào `~/.zcode`. ZCode Desktop và CLI. | [README](apps/zcode/README.md) |

**Cập nhật:** chạy lại installer để cập nhật binary và slash command. Nó cũng cập nhật plugin Claude Code đã cài khi lệnh `claude` có trong PATH của bạn (từ chối bằng `--skip-claude-plugin`); nếu không, hãy chạy `claude plugin marketplace update plannotator`, rồi `claude plugin update plannotator@plannotator`, rồi khởi động lại Claude Code (chỉ làm mới marketplace thôi thì plugin không được cập nhật). Pi: `pi update --extensions` (một lệnh `pi update` thường chỉ cập nhật Pi).

Trên Claude Code 2.1.287 trở lên, plan review, code review và annotate không bắt Claude phải chờ: Claude kết thúc lượt của nó và quyết định của bạn đến sau dưới dạng một tin nhắn. Đặt `PLANNOTATOR_CLAUDE_MOD=0` để quay lại luồng cổ điển.

Hướng dẫn đầy đủ nằm trong [tài liệu cài đặt](https://docs.plannotator.ai/open-source/start/installation).

### Gỡ cài đặt

Mặc định an toàn gỡ các thành phần đã nhận diện do Plannotator cài, và giữ lại kế hoạch, lịch sử, bản nháp, hướng dẫn và cài đặt cục bộ của bạn:

```bash
plannotator uninstall
```

Dùng `--purge` để gỡ luôn toàn bộ dữ liệu Plannotator cục bộ đã biết:

```bash
plannotator uninstall --purge
```

<details>
<summary>Gỡ cài đặt gỡ những gì, giữ những gì, và khi nào thì dừng</summary>

Purge yêu cầu gõ `purge` tại dấu nhắc và giải thích rằng dữ liệu chỉ nằm
cục bộ: nó không được lưu trên server Plannotator nào và không thể khôi phục.
Để tự động hóa, truyền `--yes` (hoặc `-y`); gỡ không tương tác sẽ từ chối chạy
nếu thiếu cờ này. Dùng `--dry-run` để xem trước công việc đã nhận diện mà không
thay đổi gì. Tích hợp với host luôn là một phần của gỡ cài đặt. Nếu một host
hỏng hoặc không khả dụng ngăn việc dọn dẹp an toàn, lệnh sẽ nêu tên trình quản
lý plugin hoặc cấu hình đang chặn, đưa hướng dẫn dọn thủ công chính xác, và
dừng lại trước khi xóa binary. Hãy hoàn tất việc dọn đó rồi chạy lại uninstall.
Nó cũng giữ lại binary khi không đọc được tệp cấu hình của một agent (kể cả của
công cụ khác), hoặc khi một hook nó không cài vẫn chạy Plannotator. Lỗi nêu tên
tệp, công cụ và việc cần làm. Một mục `plannotator-inbox` do chính bạn thêm,
hoặc một plugin Claude Code hay Droid cài cho một dự án, được nêu tên kèm cách
gỡ và không giữ lại binary. Các cơ chế này giữ xác nhận thông thường ở mặc định
phủ định, buộc kết quả không thể đảo ngược phải có một từ tường minh mạnh hơn,
đồng thời vẫn cho trình quản lý gói và script một cờ không tương tác theo
thông lệ.

Lệnh bao quát các vị trí binary thông lệ trên macOS, Linux, WSL và Windows;
`sem` sidecar được quản lý; skill, lệnh, hook,
policy, cache của installer, cùng các tệp Amp/Kiro nhận diện được; và các bản
cài Claude Code, Copilot CLI, Droid, Pi, ZCode và VS Code đã phát hiện thông qua CLI
của host tương ứng hoặc tệp cấu hình của chúng. Các cài đặt JSONC dùng chung được sửa một cách phẫu thuật,
còn các cập nhật JSON nghiêm ngặt giữ nguyên thụt lề, kiểu kết thúc dòng và
kiểu dấu ngắt dòng cuối tệp của tệp. Các tệp tùy chỉnh
hoặc không nhận diện được, skill tùy chọn cài riêng, tích hợp cục bộ theo dự
án, vị trí lưu kế hoạch bên ngoài, và cấu hình không hợp lệ được giữ nguyên
(cấu hình host sai định dạng là một lỗi an toàn). Nếu dọn dẹp báo lỗi,
CLI vẫn khả dụng cho một lần thử lại an toàn, và mục PATH trên Windows của nó
được giữ lại hoặc khôi phục khi có thể. Nếu chính việc khôi phục PATH thất bại,
kết quả in ra đường dẫn CLI đầy đủ để thử lại và yêu cầu sửa PATH thủ công.
Vì an toàn, purge từ chối các thư mục gốc của hệ thống tệp, thư mục home, thư
mục tạm dùng chung, thư mục dữ liệu là symlink, và đường dẫn dữ liệu không phải
thư mục. Các đường dẫn hiện có được so sánh theo danh tính hệ thống tệp, nên
bí danh khác hoa thường, symlink, hardlink và bind mount không thể qua mặt các
kiểm tra gốc/home/tổ tiên. Danh tính đó và mọi hàng rào chứa đựng được kiểm tra
lại sau các lệnh host đã chờ, ngay trước khối xóa dữ liệu đồng bộ; một thư mục
dữ liệu bị thay thế sẽ bị từ chối mà không đụng vào dữ liệu cũ hay dữ liệu thay
thế. Nếu thư mục dữ liệu chuyên dụng của bạn là symlink, hãy trỏ
`PLANNOTATOR_DATA_DIR` tới đích đã phân giải của nó rồi thử lại.

</details>

Nếu bạn chỉ cài extension Pi độc lập và không có CLI `plannotator`, dùng `pi remove npm:@plannotator/pi-extension`.

<details>
<summary>Claude Code: cài hook thủ công (không dùng hệ thống plugin)</summary>

Thêm vào `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "ExitPlanMode",
        "hooks": [
          {
            "type": "command",
            "command": "plannotator",
            "timeout": 345600
          }
        ]
      }
    ]
  }
}
```

</details>

<details>
<summary>Ghim một phiên bản cụ thể</summary>

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --version vX.Y.Z
```

```powershell
& ([scriptblock]::Create((irm https://plannotator.ai/install.ps1))) -Version vX.Y.Z
```

</details>

### Dùng thử

Cách nhanh nhất để thấy Plannotator làm được gì là tự gọi nó, ngay bây giờ, từ agent của bạn:

```
/plannotator-last                   # annotate the agent's last reply
/plannotator-review                 # review your current diff, PR-style
/plannotator-annotate report.html   # annotate any file, folder, or URL
```

(Slash command trong hầu hết agent; skill `$plannotator-*` trong Codex, command palette trong Amp.)

Plan review không cần lệnh nào cả. Lần tới khi agent của bạn đề xuất một kế hoạch, nó tự mở trong trình duyệt của bạn.

---

## Cách hoạt động

### Rà soát kế hoạch

```
Agent calls ExitPlanMode
  -> PermissionRequest hook fires
  -> Local server reads plan from hook input
  -> Browser opens with review UI
  -> You annotate and approve/deny
  -> Approve: agent proceeds
  -> Deny: structured feedback sent to agent
  -> Agent revises, plan diff shows what changed
```

### Rà soát code

```
You run /plannotator-review
  -> git diff captures changes (or PR fetched by URL)
  -> Browser opens with diff viewer
  -> Annotate lines, stage/unstage files
  -> Send feedback: returned to agent session
  -> Approve: "LGTM" sent
```

---

## Tích hợp

**VS Code**: Mở kế hoạch trong các tab editor, xem diff ngay trong văn bản, thêm chú thích từ gutter của editor. Cài từ [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=backnotprop.plannotator-webview).

**Obsidian**: Tự động lưu các kế hoạch đã duyệt vào một vault với YAML frontmatter, tag lấy từ tiêu đề kế hoạch, và backlink để kết nối đồ thị. Cấu hình trong bảng Settings của Plannotator.

**Bear**: Lưu kế hoạch thành ghi chú Bear với tag lồng nhau và metadata của dự án.

**Notion**: Lưu kế hoạch thành các trang con Markdown dưới một trang Notion dùng chung. Đặt `NOTION_TOKEN` trong môi trường khởi động Plannotator, rồi cấu hình trang cha trong Settings.

**GitHub / GitLab**: Truyền bất kỳ URL PR hoặc MR nào cho `/plannotator-review` và rà soát với trình xem diff đầy đủ, chú thích và cây thư mục.

---

## Remote / SSH / devcontainer

Plannotator tự phát hiện phiên SSH và chuyển sang cổng cố định `19432`. Muốn dùng cổng khác, hoặc trong devcontainer hay Docker:

```bash
export PLANNOTATOR_REMOTE=1
export PLANNOTATOR_PORT=9999  # forward this port
```

Devcontainer của VS Code tự chuyển tiếp cổng (kiểm tra tab Ports). Với SSH thuần, thêm đoạn sau vào `~/.ssh/config`, dùng giá trị `PLANNOTATOR_PORT` của bạn nếu đã đặt:

```
Host your-server
    LocalForward 19432 localhost:19432
```

Trong chế độ remote, server lắng nghe trên mọi interface (`0.0.0.0`) mà không cần đăng nhập, nên bất kỳ ai chạm tới được cổng đều dùng được, kể cả khi bạn dùng SSH tunnel. Hãy giữ cổng đóng với các mạng bạn không tin cậy.

---

## Bảo mật

Mỗi binary phát hành đều kèm một tệp SHA256 sidecar. Chứng thực [SLSA provenance](https://slsa.dev/) có từ v0.17.2. Quy trình phát hành hiện tại còn đính kèm một SBOM dạng CycloneDX JSON, đánh giá nó bằng cơ sở dữ liệu Grype mới trước khi bất cứ thứ gì được chứng thực hay công bố, và tạo chứng thực SBOM GitHub/Sigstore cho các binary và tarball npm được phát hành.

SBOM được cố ý gắn nhãn là bản kê Syft trên toàn bản phát hành về các đầu vào build và dependency đã khóa của monorepo. Nó không phải bản kê runtime chính xác theo từng binary: các executable độc lập của Bun không để lộ metadata gói JavaScript đóng gói kèm theo cho Syft. [Tài liệu cài đặt và xác minh](https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release) chính thức bao quát đường installer hiện có; các lệnh SBOM mới chính xác được đưa bên dưới và phải được sao chép sang trang Mintlify đó trước bản phát hành bật SBOM đầu tiên.

Cổng phát hành từ chối các kết quả khớp bị bỏ qua phía scanner và xử lý tính áp dụng chưa rõ một cách thận trọng như runtime khi đánh giá CISA KEV và các phát hiện Critical có thể sửa. Cấu hình Grype tường minh của nó, kết quả JSON đầy đủ, trạng thái cơ sở dữ liệu và quyết định chính sách của repo vẫn còn đó làm bằng chứng của workflow.

Để xác minh trực tiếp một binary Linux x64 đã phát hành, provenance hiện có của nó và bằng chứng SBOM mới:

```bash
tag=vX.Y.Z
version="${tag#v}"
mkdir -p /tmp/plannotator-release-verify
gh release download "$tag" --repo backnotprop/plannotator \
  --pattern 'plannotator-linux-x64*' \
  --pattern "plannotator-${version}-release-sbom.cdx.json*" \
  --dir /tmp/plannotator-release-verify

(cd /tmp/plannotator-release-verify && sha256sum --check plannotator-linux-x64.sha256)
(cd /tmp/plannotator-release-verify && sha256sum --check "plannotator-${version}-release-sbom.cdx.json.sha256")

gh attestation verify /tmp/plannotator-release-verify/plannotator-linux-x64 \
  --repo backnotprop/plannotator --source-ref "refs/tags/$tag" \
  --signer-workflow backnotprop/plannotator/.github/workflows/release.yml \
  --predicate-type https://slsa.dev/provenance/v1

gh attestation verify /tmp/plannotator-release-verify/plannotator-linux-x64 \
  --repo backnotprop/plannotator --source-ref "refs/tags/$tag" \
  --signer-workflow backnotprop/plannotator/.github/workflows/release.yml \
  --predicate-type https://cyclonedx.org/bom
```

Đây là các khẳng định riêng biệt trên cùng một digest của artifact: provenance xác định builder/nguồn/workflow của nó, còn predicate CycloneDX mô tả bản kê trên toàn bản phát hành. Runbook phát hành cũng chuẩn hóa SBOM đã tải và predicate đã chứng thực bằng `jq -S` rồi so sánh chúng.

Để xác minh khi cài đặt:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --verify-attestation
```

Yêu cầu `gh` CLI nhưng không cần đăng nhập: installer lấy attestation bundle từ API chứng thực công khai của GitHub và xác minh bằng `gh attestation verify --bundle` (bước trích xuất cần node, python3 hoặc jq trong PATH; cách lấy có xác thực của gh là phương án dự phòng). Cũng có thể đặt cố định trong `~/.plannotator/config.json`:

```json
{ "verifyAttestation": true }
```

Xác minh của installer vẫn là tùy chọn bật thêm và xác minh SLSA build provenance; cài đặt thông thường không yêu cầu `gh`. Xem [tài liệu cài đặt chính thức](https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release) để biết chi tiết.

---

## Cấu hình

Cài đặt được lưu trong cookie (không phải localStorage) vì mỗi lần gọi hook chạy trên một cổng ngẫu nhiên. Bạn cũng có thể đặt tùy chọn qua biến môi trường hoặc `~/.plannotator/config.json`.

### Điều khiển Vim (tùy chọn)

Các view plan và annotate có một profile **Vim controls** tắt theo mặc định tại
**Settings → Vim**. Sau khi bật, đưa tiêu điểm vào tài liệu và dùng `j` / `k`
để di chuyển từng block đã render một. Sau khi `l` tinh chỉnh vào một cấp ngữ
nghĩa, `j` / `k` di chuyển giữa các hàng, ô hoặc target nội tuyến cùng cấp;
`h` quay lại target chứa nó. Tinh chỉnh qua target sâu nhất sẽ vào văn bản. `v`
bắt đầu chọn Visual theo ký tự và
`V` chọn toàn bộ block. `Space` mở thanh công cụ chú thích thông thường; `c`,
`d`, `m` và `t` chọn các hành động comment, redline, markup và label. Cùng một
đồ thị target ngữ nghĩa điều khiển cả Pinpoint bằng con trỏ và điều hướng bằng
bàn phím. Nhấn
`?` trong tài liệu để xem tham chiếu phím theo ngữ cảnh. Các ô nhập, hộp thoại,
editor, `Tab` và mọi tương tác bằng con trỏ giữ nguyên hành vi gốc.
Tài liệu tự nhận tiêu điểm khi trang ở trạng thái trung tính;
nhấn `Escape` từ phần chrome của app để quay lại tài liệu mà không cần nhấp.
Một nút bật/tắt **Vim HUD** nữa, cũng tắt theo mặc định, xuất hiện bên dưới Vim controls. Nó
dùng phong cách demo sản phẩm cho reticle của target trực tiếp và ngữ cảnh
điều hướng. **Key panel** ở góc dưới phải của nó có thể ẩn độc lập trong khi
reticle vẫn hoạt động; `?` vẫn mở bản đồ phím đầy đủ khi cần. Panel
hiển thị các phím vừa xử lý, giai đoạn block/line/word/Visual hiện tại, và
ý nghĩa của lệnh mà không ghi lại văn bản gõ vào bình luận hay các control
khác.
Xem [Điều khiển Vim](docs/vim-controls.vi.md) để biết hợp đồng tương tác và
kiến trúc triển khai.

| Biến | Mô tả |
|---|---|
| `PLANNOTATOR_REMOTE` | `1`/`true` cho chế độ remote, `0`/`false` cho cục bộ, không đặt để tự phát hiện SSH |
| `PLANNOTATOR_PORT` | Cổng cố định (mặc định: ngẫu nhiên ở cục bộ, `19432` ở remote) |
| `PLANNOTATOR_BROWSER` | Trình duyệt tùy chỉnh để mở kế hoạch. `none` (cũng như `false`, `0`, `off`, `no`, `true`, `1`, `:`) không mở trình duyệt nào; URL của phiên luôn được in ra. |
| `PLANNOTATOR_PRESENTER` | Một chương trình presenter bên ngoài (ví dụ plugin [Herdr](https://github.com/plannotator/herdr-plannotator)) hiển thị các phiên trong bề mặt riêng của nó thay vì trình duyệt và đóng chúng khi kết thúc. Cũng là khóa `presenter` trong `~/.plannotator/config.json`. Presenter bị lỗi sẽ quay lại trình duyệt. |
| `PLANNOTATOR_AI` | `disabled` để tắt Ask AI, Review Agents và Guided Review |
| `PLANNOTATOR_SHARE` | `disabled` để tắt chia sẻ URL |
| `PLANNOTATOR_SHARE_URL` | Base URL tùy chỉnh cho liên kết chia sẻ (portal tự host) |
| `PLANNOTATOR_PASTE_URL` | Base URL của API dịch vụ paste |
| `PLANNOTATOR_ORIGIN` | Ghi đè phát hiện agent: `claude-code`, `amp`, `droid`, `opencode`, `codex`, `copilot-cli`, `gemini-cli`, `kiro-cli`, `pi`, `oh-my-pi`, `mistral-vibe`, `qwen-code`, `dsh`, `zcode`, `antigravity` |
| `PLANNOTATOR_JINA` | `0`/`false` để tắt Jina Reader cho chú thích URL |
| `JINA_API_KEY` | API key của Jina Reader để có giới hạn tốc độ cao hơn |
| `PLANNOTATOR_DATA_DIR` | Thư mục gốc cho các tệp do Plannotator quản lý (kế hoạch, lịch sử, bản nháp, `config.json`). Mặc định: `~/.plannotator`; nếu thư mục đó không tồn tại và `$XDG_DATA_HOME` được đặt thành một đường dẫn tuyệt đối, `$XDG_DATA_HOME/plannotator` được dùng thay thế (cũng dùng khi `~/.plannotator` không chứa dữ liệu nào của Plannotator nhưng thư mục XDG thì có). `plannotator data-dir` in ra thư mục đang dùng |

Các tệp do Plannotator quản lý nằm dưới `~/.plannotator` theo mặc định. Một số tùy chọn giao diện được lưu trong cookie chức năng của trình duyệt. Để chuyển vị trí các tệp (ví dụ, cho một thư mục home sạch theo chuẩn XDG):

```bash
export PLANNOTATOR_DATA_DIR=~/.local/share/plannotator
```

---

## Phát triển

Dùng Bun cho các bản build từ mã nguồn để các bản vá phụ thuộc của repo được áp dụng.
Một phụ thuộc file-tree chưa vá có thể khiến trang Code Review trống trơn.

```bash
bun install --frozen-lockfile

bun run dev:hook       # Plan review server
bun run dev:review     # Code review editor
bun run dev:marketing  # Marketing site (plannotator.ai)
bun run dev:vscode     # VS Code extension (watch mode)
```

### Build

```bash
bun run build          # Main targets (hook + opencode + dsh)
bun run build:hook     # Single-file HTML for the hook server
bun run build:review   # Code review editor
bun run build:opencode # OpenCode plugin
bun run build:dsh      # DeepSeek Harness plugin
bun run build:vscode   # VS Code extension
```

Thứ tự build quan trọng. Bản build hook sao chép HTML đã build sẵn từ `apps/review/dist/`. Nếu bạn sửa code giao diện trong `packages/ui/`, `packages/editor/` hoặc `packages/review-editor/`, hãy rebuild app review trước:

```bash
bun run --cwd apps/review build && bun run build:hook
```

Kiểm thử plugin cục bộ:

```bash
claude --plugin-dir ./apps/hook
```

Build binary đầy đủ:

```bash
bun run --cwd apps/review build && bun run build:hook && \
  bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --no-compile-autoload-tsconfig --no-compile-autoload-package-json --outfile ~/.local/bin/plannotator
```


---

## Giấy phép

Copyright 2025-2026 backnotprop

Cấp phép kép theo [Apache 2.0](LICENSE-APACHE) hoặc [MIT](LICENSE-MIT) tùy bạn chọn.

Các đóng góp được cấp phép kép theo cùng điều khoản, trừ khi bạn tuyên bố rõ khác đi.
