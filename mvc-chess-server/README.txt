ШАХМАТЫ МУЛЬТИВСЕЛЕННОЙ — онлайн-сервер
========================================

Что это: игра + сервер в одном. Сервер хранит комнаты, проверяет ходы, ведёт ботов и часы.
Играть можно без аккаунтов, просто по ссылке и коду комнаты — даже когда создатель комнаты вышел.

Запуск на своём компьютере (для проверки):
  1. Установи Node.js (nodejs.org, версия 18 или новее)
  2. В этой папке:  npm install   затем   npm start
  3. Открой http://localhost:3000

Бесплатный запуск в интернете (Render.com) — пошагово:
  1. github.com -> зарегистрируйся -> New repository (название mvc-chess, Public) -> «uploading an existing file».
  2. Перетащи туда ВСЁ содержимое этой папки (server.js, engine.js, package.json, render.yaml, папку public). Commit changes.
  3. render.com -> Get Started -> войди через GitHub -> New + -> Web Service -> выбери репозиторий mvc-chess.
  4. Настройки: Language = Node, Build Command = npm install, Start Command = npm start, Instance Type = Free. Create Web Service.
  5. Через 2–3 минуты статус «Live». Ссылка вида https://mvc-chess-xxxx.onrender.com — это и есть игра. Скидывай её друзьям.

Чтобы бесплатный сервер не «засыпал»: на cron-job.org (бесплатно) создай задачу, которая каждые 10 минут открывает
  https://ТВОЯ-ССЫЛКА.onrender.com/health

Установка как приложение на Андроид: открой ссылку в Chrome -> меню ⋮ -> «Установить приложение» (или «Добавить на главный экран»).
