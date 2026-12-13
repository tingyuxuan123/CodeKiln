import { Outlet } from 'react-router'
import { Workspace } from '../components/Workspace'

export default function Layout() {
  return (
    <Workspace>
      <Outlet />
    </Workspace>
  )
}
