import { useEffect, useState } from "react";
import { Dimensions, Keyboard } from "react-native";

/** Whether a keyboard is on screen. */
export function useKeyboardVisible(): boolean {
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        // The iPad's own hide key can report another "show" whose frame is below the window.
        const show = Keyboard.addListener("keyboardWillShow", (event) =>
            setVisible(event.endCoordinates.screenY < Dimensions.get("window").height),
        );
        const hide = Keyboard.addListener("keyboardWillHide", () => setVisible(false));
        const hidden = Keyboard.addListener("keyboardDidHide", () => setVisible(false));
        return () => {
            show.remove();
            hide.remove();
            hidden.remove();
        };
    }, []);
    return visible;
}
