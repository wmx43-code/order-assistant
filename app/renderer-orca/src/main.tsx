import { createRoot } from 'react-dom/client'
import { App } from './App'
import { adaptApi } from './api'
import './style.css'
import './orders.css'

const root = createRoot(document.getElementById('root')!)
const api = window.agentApi
if (api) root.render(<App api={adaptApi(api)} />)
else
  root.render(
    <main className="welcome">
      <h1>订单助手</h1>
      <p>请从桌面应用打开，以连接本地工作区。</p>
    </main>,
  )
