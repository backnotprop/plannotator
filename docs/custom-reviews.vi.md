[English](custom-reviews.md) | Tiếng Việt

> Đây là bản dịch của cộng đồng; bản tiếng Anh [custom-reviews.md](custom-reviews.md) là tài liệu tham chiếu mới nhất.

# Review tùy chỉnh

Review tùy chỉnh là một Agent Skill. Trỏ Plannotator vào một skill và nó chạy
review bằng hướng dẫn của skill đó. Skill trở thành bài review. Hướng dẫn
review mặc định không được thêm vào, và các phát hiện quay lại theo cùng một cách.

## Bật một review tùy chỉnh

Bạn vốn đã giữ các skill trong các thư mục toàn cục (`~/.claude/skills`,
`~/.codex/skills`, `~/.agents/skills`). Liệt kê những skill bạn muốn dùng làm
review trong `~/.plannotator/review-skills.json`:

```json
{ "version": 1, "enabled": ["security-review", "api-contracts"] }
```

Tên là tên thư mục của skill, hoặc `plugin:skill` đối với skill đi kèm
một plugin (xem bên dưới). Chạy một code review, chọn skill, chạy nó.
Các phát hiện quay lại như hiện nay.

Không có `review-skills.json`? Bạn nhận review mặc định, không đổi.

## Cách hoạt động

Plannotator đọc phần thân `SKILL.md` của skill lúc khởi chạy và dùng nó làm
prompt review. Skill định nghĩa bài review; prompt review mặc định
bị bỏ đi, và tin nhắn người dùng được cắt gọn thành ngữ cảnh git hoặc PR mà agent
cần để tìm các thay đổi. Việc đọc là trực tiếp. Sửa skill theo cách thông thường và
lần review tiếp theo sẽ nhận thay đổi. Không có gì được sao chép.

Một số skill mang theo `references/`, `scripts/` hoặc `assets/`. Với những skill đó, Plannotator
cho agent biết thư mục skill ở đâu, và agent mở các tệp đó
khi cần từ nơi chúng vốn đang ở.

## Điều gì được tính là một skill

Một skill trong một thư mục toàn cục của bạn được đặt tên theo tên thư mục của nó. Skill Claude Code đồng bộ từ claude.ai (`~/.claude/skills/synced/<account>/`) cũng vậy.

Skill từ các plugin bạn đã cài và bật cho người dùng của mình cũng được liệt kê.
Skill của một plugin Claude Code hoặc Codex, hay của một extension Qwen Code, được đặt tên
`plugin:skill`, ví dụ `github:pr-comments`. Skill của một extension Gemini CLI,
và skill trong một thư mục mà cấu hình OpenCode của bạn liệt kê, giữ tên thư mục
của chúng. Một plugin bạn đã tắt, hoặc cài cho một dự án, sẽ không được liệt kê.

Hướng dẫn là phần thân `SKILL.md` với
khối frontmatter ở đầu đã bị loại bỏ. Plannotator không đọc
frontmatter: không `name`, không `description`, không YAML.

## Skill được commit vào repo

Khi bạn rà soát thay đổi của chính mình (công việc chưa commit, một nhánh cục bộ, một
worktree khác), các skill trong cây làm việc đang được rà soát cũng được liệt kê:
`.claude/skills/` và `.agents/skills/` ở gốc repo. Chúng được đặt tên
theo tên thư mục và gắn nhãn `repo` trong bộ chọn. Bật một skill từ
bộ chọn; nó được bật chỉ cho repo đó, trong mọi worktree của cùng bản clone.
Một repo khác có skill cùng tên sẽ bắt đầu với skill đó ở trạng thái tắt. Bộ chọn
ghi lại nó dưới thư mục của bản clone trong `review-skills.json`:

```json
{
  "version": 1,
  "enabled": ["security-review"],
  "repos": { "/Users/you/code/shop": ["pr-review"] }
}
```

Nếu một skill của chính bạn có cùng tên, cả hai đều được liệt kê, mỗi skill cho biết
nó đến từ đâu, và bạn bật từng skill riêng. Trong trình đơn thả xuống rà soát,
mỗi skill mang cùng nhãn như trong bộ chọn: `repo` cho skill của repo,
thư mục harness (`claude`, `codex`, ...) cho skill của bạn.

Một bản Plannotator cũ hơn không biết `repos`: nếu nó bật một skill, nó ghi lại
tệp mà không có mục đó, và các skill của repo bạn đã bật sẽ tắt cho đến khi bạn bật
lại chúng. Điều này xảy ra khi hai bản cài khác phiên bản dùng chung một thư mục
dữ liệu, ví dụ một CLI và một extension Pi.

Một pull request không liệt kê skill nào của repo, nên một pull request không thể thay đổi
hướng dẫn mà nó được rà soát bằng. Plugin cài cho một
dự án cũng vậy.

## Chuyển từ profile JSON

Các profile `~/.plannotator/reviews/*.json` cũ đã bị loại bỏ. Để chuyển một profile sang: đặt
văn bản hướng dẫn của nó vào một `SKILL.md` dưới một thư mục skill toàn cục, rồi thêm
tên của skill đó vào `~/.plannotator/review-skills.json`.
