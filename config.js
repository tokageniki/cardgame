// Supabase の接続先（anon キーはブラウザに公開して良いキーです）
window.CARDGAME_CONFIG = {
  supabaseUrl: "https://gfmsljkusgihpuylyxno.supabase.co",
  supabaseKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdmbXNsamt1c2dpaHB1eWx5eG5vIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0MDcxODcsImV4cCI6MjExMjk4MzE4N30.HtOI3kEeENbtddJ7zkj_fQUTDBnJBUiiD1sPpucK6Lc",
  table: "cardgame_boards",
  imageBucket: "cardgame-images",
  // スリーブ画像を設定していないときのカードの裏面（ふつうのカード・GR）。画像は Supabase Storage に置いてある
  defaultBack: "https://gfmsljkusgihpuylyxno.supabase.co/storage/v1/object/public/cardgame-images/cards/defaults/back-main.jpg",
  defaultGrBack: "https://gfmsljkusgihpuylyxno.supabase.co/storage/v1/object/public/cardgame-images/cards/defaults/back-gr.jpg",   // デッキ画像から切り出したカード画像の置き場
};
