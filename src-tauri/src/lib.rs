#[tauri::command]
async fn save_export_file(filename: String, content: String) -> Result<bool, String> {
    let dialog = rfd::AsyncFileDialog::new().set_file_name(&filename);
    if let Some(file_handle) = dialog.save_file().await {
        file_handle
            .write(content.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        Ok(true)
    } else {
        Ok(false)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![save_export_file])
        .run(tauri::generate_context!())
        .expect("error while running ExamSprint desktop application");
}
