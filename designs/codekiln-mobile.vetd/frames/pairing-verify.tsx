export const frame = { width: 390, height: 844, title: "03 · 核验码确认" };

import { PairingScreen } from "../components/screens/PairingScreen";

export default function PairingVerify() {
	return <PairingScreen initialStep="verify" />;
}
