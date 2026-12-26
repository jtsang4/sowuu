import { addTranslations } from "@sowuu/ui";
import { mount } from "svelte";
import App from "./App.svelte";
import "./styles.css";
import zh from "./zh.ts";

addTranslations({ zh });
document.documentElement.lang = navigator.language;
mount(App, { target: document.getElementById("root")! });
