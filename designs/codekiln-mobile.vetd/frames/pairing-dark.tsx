export const frame = { width: 390, height: 844, title: "02 · 扫码配对（深色）" };

import { PairingScreen } from "../components/screens/PairingScreen";

export default function PairingDark() {
	return <PairingScreen initialStep="scan" />;
}
