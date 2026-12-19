export const pipelines = [
  {
    id: 'post-match-review',
    name: '試合後レビュー',
    summary: 'dev の複数試合を比較し、攻守の切り替え傾向と映像で確認すべき場面を整理します。',
    steps: ['dev 試合を選択', '注釈傾向を集計', '映像確認リスト化'],
    targetTab: 'studio',
    prompt: '選択した試合の集計から、攻守の切り替えで注目すべき傾向を3点挙げ、映像で優先的に確認すべき場面の観点を整理してください。'
  },
  {
    id: 'skill-improvement',
    name: 'Skill 改善サイクル（Code → Router → Harness）',
    summary: '確認済みの観察から保存した改善候補と現行 Skill の差分を照合し、Router での確認へ繋ぎます。',
    steps: ['改善候補を照合', 'Router 確認コマンド', 'Harness レビュー登録'],
    targetTab: 'reviews',
    prompt: ''
  },
  {
    id: 'analysis-to-code',
    name: '分析からコード改善',
    summary: '分析環境を診断し、再現テストと分析ロジック改善のための開発フローを開始します。',
    steps: ['環境を診断 (/doctor)', '関連ファイルを参照', '変更案とテスト確認'],
    targetTab: 'files',
    prompt: '/doctor'
  },
  {
    id: 'repo-care',
    name: 'Repo Care（品質点検）',
    summary: 'Git 状態・公開ツリー・テスト実行をまとめて確認し、改善候補を洗い出します。',
    steps: ['Git 状態確認 (/git)', 'テスト・公開検査', '改善候補の整理'],
    targetTab: 'terminal',
    prompt: '/git'
  }
];
