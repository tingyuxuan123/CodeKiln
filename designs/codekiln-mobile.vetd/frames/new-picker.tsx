export const frame = { width: 390, height: 844, title: "07 · 切换项目与模型" };

import { NewTaskScreen } from "../components/screens/NewTaskScreen";

export default function NewPicker() {
	return <NewTaskScreen initialSheet="project" />;
}
