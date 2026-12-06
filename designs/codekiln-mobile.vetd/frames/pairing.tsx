export const frame = { width: 390, height: 844, title: "02 · 扫码配对" };

import { PairingScreen } from "../components/screens/PairingScreen";

export default function Pairing() {
	return <PairingScreen initialStep="scan" />;
}
