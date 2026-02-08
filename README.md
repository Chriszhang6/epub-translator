# EPUB 翻译工具

将英文 EPUB 电子书翻译成简体中文的 Web 应用。

## 功能特点

- 🌐 纯前端处理，所有翻译在浏览器中完成
- 🤖 使用 Google AI 免费翻译（Gemma 模型）
- 📚 支持大文件翻译（最大 20MB）
- 🔄 自动重试机制，永不放弃
- 📊 实时进度显示
- 💾 部分翻译自动保存
- 📱 移动端友好设计

## 本地运行

```bash
# 安装依赖
npm install

# 启动服务器
npm start

# 访问 http://localhost:3000
```

## 部署到 Heroku

### 方法一：通过 Heroku CLI

```bash
# 登录 Heroku
heroku login

# 创建应用
heroku create your-app-name

# 推送代码
git push heroku main

# 打开应用
heroku open
```

### 方法二：通过 GitHub

1. 将代码推送到 GitHub
2. 在 Heroku Dashboard 创建新应用
3. 连接 GitHub 仓库
4. 点击 Deploy

## 使用说明

1. **获取 API Key**
   - 访问 [Google AI Studio](https://ai.google.dev/)
   - 创建免费的 API Key

2. **上传 EPUB**
   - 点击上传区域选择 EPUB 文件
   - 或直接拖拽文件到上传区域

3. **开始翻译**
   - 点击"开始翻译"按钮
   - 等待翻译完成（大文件可能需要较长时间）
   - 翻译完成后点击下载按钮

## 技术栈

- **后端**: Express.js
- **前端**: 原生 JavaScript
- **EPUB 处理**: JSZip
- **翻译 API**: Google AI (Gemma 模型)

## 注意事项

- API Key 保存在浏览器的 localStorage 中，不会上传到服务器
- 翻译过程中请保持页面打开
- 遇到 rate limit 时会自动等待并重试
- 部分翻译会自动保存，即使中断也不会丢失进度

## License

MIT
