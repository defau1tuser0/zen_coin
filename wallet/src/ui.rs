use crate::core::Core;
use anyhow::Result;
use cursive::Cursive;
use cursive::event::{Event, Key};
use cursive::traits::*;
use cursive::views::{
    Button, Dialog, EditView, LinearLayout, Panel, ResizedView, TextContent, TextView,
};
use std::sync::{Arc, Mutex};
use tracing::*;
use zen_coin_lib::crypto::generate_mnemonic;

#[derive(Clone, Copy)]
enum Unit {
    Zen,
    Z,
}

fn convert_amount(amount: f64, from: Unit, to: Unit) -> f64 {
    match (from, to) {
        (Unit::Zen, Unit::Z) => amount * 100_000_000.0,
        (Unit::Z, Unit::Zen) => amount / 100_000_000.0,
        _ => amount,
    }
}

pub fn run_ui(core: Arc<Core>, balance_content: TextContent) -> Result<()> {
    info!("Initializing UI");
    let mut siv = cursive::default();
    
    // Check if mnemonic exists
    let has_mnemonic = {
        let config = core.runtime.block_on(core.config.lock());
        config.mnemonic.is_some()
    };

    if !has_mnemonic {
        show_onboarding(&mut siv, core.clone(), balance_content);
    } else {
        setup_siv(&mut siv, core.clone(), balance_content);
    }

    info!("Starting UI event loop");
    siv.run();
    info!("UI event loop ended");
    Ok(())
}

fn show_onboarding(siv: &mut Cursive, core: Arc<Core>, balance_content: TextContent) {
    let c1 = core.clone();
    let b1 = balance_content.clone();
    let c2 = core.clone();
    let b2 = balance_content.clone();

    siv.add_layer(
        Dialog::around(
            LinearLayout::vertical()
                .child(TextView::new("Welcome to Zen Coin Wallet!").center())
                .child(TextView::new("No wallet found. Would you like to create or import?").center())
        )
        .title("Onboarding")
        .button("Create New Wallet", move |s| {
            let m = generate_mnemonic();
            show_mnemonic_backup(s, c1.clone(), m, b1.clone());
        })
        .button("Import Mnemonic", move |s| {
            show_import_mnemonic(s, c2.clone(), b2.clone());
        })
        .button("Quit", |s| s.quit())
    );
}

fn show_mnemonic_backup(siv: &mut Cursive, core: Arc<Core>, mnemonic: String, balance_content: TextContent) {
    let c_clone = core.clone();
    let m_clone = mnemonic.clone();
    let bc_clone = balance_content.clone();
    let c_back = core.clone();
    let bc_back = balance_content.clone();

    siv.pop_layer();
    siv.add_layer(
        Dialog::around(
            LinearLayout::vertical()
                .child(TextView::new("Your new mnemonic (12 words)."))
                .child(TextView::new("KEEP THIS SAFE! If you lose it, you lose your coins.").center())
                .child(Panel::new(TextView::new(&mnemonic)))
        )
        .title("Backup Mnemonic")
        .button("I have saved it", move |s| {
            finish_onboarding(s, c_clone.clone(), m_clone.clone(), bc_clone.clone());
        })
        .button("Back", move |s| show_onboarding(s, c_back.clone(), bc_back.clone()))
    );
}

fn show_import_mnemonic(siv: &mut Cursive, core: Arc<Core>, balance_content: TextContent) {
    let c_clone = core.clone();
    let bc_clone = balance_content.clone();
    let c_back = core.clone();
    let bc_back = balance_content.clone();

    siv.pop_layer();
    siv.add_layer(
        Dialog::around(
            LinearLayout::vertical()
                .child(TextView::new("Enter your 12-word mnemonic phrase:"))
                .child(EditView::new().with_name("mnemonic_input"))
        )
        .title("Import Wallet")
        .button("Import", move |s| {
            let content = s.call_on_name("mnemonic_input", |v: &mut EditView| v.get_content()).unwrap();
            let m = content.to_string(); 
            finish_onboarding(s, c_clone.clone(), m, bc_clone.clone());
        })
        .button("Back", move |s| show_onboarding(s, c_back.clone(), bc_back.clone()))
    );
}

fn finish_onboarding(siv: &mut Cursive, core: Arc<Core>, mnemonic: String, balance_content: TextContent) {
    let core_clone = core.clone();
    let balance_content_clone = balance_content.clone();
    let sink = siv.cb_sink().clone();

    core.runtime.spawn(async move {
        {
            let mut config = core_clone.config.lock().await;
            config.mnemonic = Some(mnemonic);
        }
        let _ = core_clone.save().await;
        let _ = core_clone.update_address_cache().await;

        let _ = sink.send(Box::new(move |s| {
            s.pop_layer();
            setup_siv(s, core_clone, balance_content_clone);
        }));
    });
}

fn setup_siv(siv: &mut Cursive, core: Arc<Core>, balance_content: TextContent) {
    siv.set_autorefresh(true);
    siv.set_window_title("ZEN wallet".to_string());
    siv.add_global_callback('q', |s| s.quit());
    setup_menubar(siv, core.clone());
    setup_layout(siv, core, balance_content);
    siv.add_global_callback(Event::Key(Key::Esc), |siv| siv.select_menubar());
    siv.select_menubar();
}

fn setup_menubar(siv: &mut Cursive, core: Arc<Core>) {
    let c_send = core.clone();
    let c_backup = core.clone();
    siv.menubar()
        .add_leaf("Send", move |s| show_send_transaction(s, c_send.clone()))
        .add_leaf("Backup", move |s| show_backup_dialog(s, c_backup.clone()))
        .add_leaf("Quit", |s| s.quit());
    siv.set_autohide_menu(false);
}

fn show_backup_dialog(s: &mut Cursive, core: Arc<Core>) {
    let config = tokio::runtime::Handle::current().block_on(core.config.lock());
    let m = config.mnemonic.clone().unwrap_or_else(|| "No mnemonic found".to_string());
    s.add_layer(
        Dialog::around(
            LinearLayout::vertical()
                .child(TextView::new("Your Mnemonic Seed Phrase (Keep this private!)"))
                .child(TextView::new("Never share these words with anyone.").center())
                .child(Panel::new(TextView::new(m)))
        )
        .title("Wallet Backup")
        .button("Close", |s| { s.pop_layer(); })
    );
}

fn setup_layout(siv: &mut Cursive, core: Arc<Core>, balance_content: TextContent) {
    let instruction = TextView::new("Press Escape to select the top menu");
    let balance_panel = Panel::new(TextView::new_with_content(balance_content)).title("Balance");
    
    let address = core.runtime.block_on(core.address.lock()).clone();
    let address_view = TextView::new(address).with_name("wallet_address");
    let address_panel = Panel::new(address_view).title("Your Address (m/44'/42'/0'/0/i)");

    let info_layout = create_info_layout(&core);
    
    let layout = LinearLayout::vertical()
        .child(instruction)
        .child(balance_panel)
        .child(address_panel)
        .child(info_layout);
    siv.add_layer(layout)
}

fn create_info_layout(core: &Arc<Core>) -> LinearLayout {
    let mut info_layout = LinearLayout::horizontal();
    
    let config = tokio::runtime::Handle::current().block_on(core.config.lock());
    
    // Left panel: Wallet Status
    let info_content = format!(
        "Derivation Index: {}\nChange Index: {}\nNode: {}",
        config.receive_index,
        config.change_index,
        config.default_node
    );
    
    info_layout.add_child(ResizedView::with_full_width(
        Panel::new(TextView::new(info_content)).title("Wallet Info"),
    ));

    // Right panel: Contacts (restored from previous UI style)
    let contacts_content = config.contacts.iter()
        .map(|contact| contact.name.clone())
        .collect::<Vec<String>>()
        .join("\n");

    info_layout.add_child(ResizedView::with_full_width(
        Panel::new(TextView::new(contacts_content)).title("Contacts"),
    ));
    info_layout
}

fn show_send_transaction(s: &mut Cursive, core: Arc<Core>) {
    let unit = Arc::new(Mutex::new(Unit::Zen));
    let c = core.clone();
    s.add_layer(
        Dialog::around(create_transaction_layout(unit.clone()))
            .title("Send Transaction")
            .button("Send", move |siv| {
                send_transaction(siv, c.clone(), *unit.lock().unwrap())
            })
            .button("Cancel", |siv| {
                siv.pop_layer();
            }),
    );
}

fn create_transaction_layout(unit: Arc<Mutex<Unit>>) -> LinearLayout {
    LinearLayout::vertical()
        .child(TextView::new("Recipient:"))
        .child(EditView::new().with_name("recipient"))
        .child(TextView::new("Amount:"))
        .child(EditView::new().with_name("amount"))
        .child(create_unit_layout(unit))
}

fn create_unit_layout(unit: Arc<Mutex<Unit>>) -> LinearLayout {
    LinearLayout::horizontal()
        .child(TextView::new("Unit: "))
        .child(TextView::new_with_content(TextContent::new("Zen")).with_name("unit_display"))
        .child(Button::new("Switch", move |s| {
            let mut u = unit.lock().unwrap();
            *u = match *u { Unit::Zen => Unit::Z, Unit::Z => Unit::Zen };
            s.call_on_name("unit_display", |view: &mut TextView| {
                view.set_content(match *u { Unit::Zen => "Zen", Unit::Z => "Z" });
            });
        }))
}

fn send_transaction(siv: &mut Cursive, core: Arc<Core>, unit: Unit) {
    let r_rc = siv.call_on_name("recipient", |view: &mut EditView| view.get_content()).unwrap();
    let recipient = r_rc.to_string(); // Convert Rc<String> to String for thread-safe move
    
    let a_rc = siv.call_on_name("amount", |view: &mut EditView| view.get_content()).unwrap();
    let amount_str = a_rc.to_string(); // Convert Rc<String> to String for thread-safe move
    
    let amount: f64 = amount_str.parse().unwrap_or(0.0);
    let amount_z = convert_amount(amount, unit, Unit::Z) as u64;

    let sink = siv.cb_sink().clone();
    let c = core.clone();
    
    core.runtime.spawn(async move {
        let res = c.send_transaction_async(&recipient, amount_z).await;
        let _ = sink.send(Box::new(move |s| {
            match res {
                Ok(_) => {
                    s.add_layer(Dialog::text("Transaction sent").title("Success").button("OK", |s| {
                        s.pop_layer();
                        s.pop_layer();
                    }));
                }
                Err(e) => {
                    s.add_layer(Dialog::text(format!("Error: {}", e)).title("Error").button("OK", |s| {
                        s.pop_layer();
                    }));
                }
            }
        }));
    });
}
