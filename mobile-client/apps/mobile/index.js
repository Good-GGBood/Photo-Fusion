// OS headless tasks must register before the router can defer loading screens.
import "./src/sync/background/tasks";
import "expo-router/entry";
