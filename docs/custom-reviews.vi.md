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

Tên là tên thư mục của skill. Chạy một code review, chọn skill, chạy nó.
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

Tên là tên thư mục. Hướng dẫn là phần thân `SKILL.md` với
khối frontmatter ở đầu đã bị loại bỏ. Plannotator không đọc
frontmatter: không `name`, không `description`, không YAML.

Chỉ skill toàn cục. Một skill được commit vào repo sẽ bị bỏ qua. (Nếu không, một pull request từ
một fork có thể thả hướng dẫn thẳng vào reviewer của bạn.)

## Chuyển từ profile JSON

Các profile `~/.plannotator/reviews/*.json` cũ đã bị loại bỏ. Để chuyển một profile sang: đặt
văn bản hướng dẫn của nó vào một `SKILL.md` dưới một thư mục skill toàn cục, rồi thêm
tên của skill đó vào `~/.plannotator/review-skills.json`.
