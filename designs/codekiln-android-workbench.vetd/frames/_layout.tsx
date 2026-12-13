import { Provider } from '../components/state'
import { Shell } from '../components/ui'

export default function Layout(){
  return (
    <Provider>
      <Shell />
    </Provider>
  )
}
