import { Routes, Route, useLocation } from 'react-router-dom'
import Layout from './components/layout/Layout'
import QueryPage from './pages/QueryPage'
import ReportPage from './pages/ReportPage'
import PostPage from './pages/PostPage'
import ComparePage from './pages/ComparePage'
import AdminPage from './pages/AdminPage'
import { supabase } from './lib/supabase'

function AppRoutes() {
  const { pathname } = useLocation()
  const isAdmin = pathname === '/admin'

  if (isAdmin) {
    return (
      <Routes>
        <Route path="/admin" element={supabase ? <AdminPage /> : <p className="p-6">此預覽未連接後台資料庫。</p>} />
      </Routes>
    )
  }

  return (
    <Layout>
      {!supabase && <p role="status" className="bg-[#eef6fd] px-4 py-2 text-center text-sm text-[#164776]">預覽版：未連接正式成交資料庫，不會送出回報或寫入資料。</p>}
      <Routes>
        <Route path="/" element={<QueryPage />} />
        <Route path="/report" element={<ReportPage />} />
        <Route path="/post" element={<PostPage />} />
        <Route path="/compare" element={<ComparePage />} />
      </Routes>
    </Layout>
  )
}

export default function App() {
  return <AppRoutes />
}
