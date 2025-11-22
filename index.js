const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, PermissionFlagsBits } = require('discord.js');
const sqlite3 = require('sqlite3').verbose();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildModeration
    ]
});

// Database setup
const db = new sqlite3.Database('./exchange.db');

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS exchanges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        user_tag TEXT,
        send_method TEXT,
        receive_method TEXT,
        currency TEXT,
        amount REAL,
        status TEXT DEFAULT 'open',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    
    db.run(`CREATE TABLE IF NOT EXISTS exchange_stats (
        user_id TEXT PRIMARY KEY,
        user_tag TEXT,
        total_amount REAL DEFAULT 0,
        exchange_count INTEGER DEFAULT 0
    )`);
    
    db.run(`CREATE TABLE IF NOT EXISTS server_stats (
        guild_id TEXT PRIMARY KEY,
        total_exchanged REAL DEFAULT 0,
        total_transactions INTEGER DEFAULT 0
    )`);
    
    db.run(`CREATE TABLE IF NOT EXISTS moderation_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        moderator_id TEXT,
        moderator_tag TEXT,
        action TEXT,
        target_id TEXT,
        target_tag TEXT,
        reason TEXT,
        duration TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
});

const activeExchanges = new Map();

client.once('ready', () => {
    console.log(`✅ Bot is online as ${client.user.tag}!`);
    console.log(`💱 Exchange bot ready! Use !setup_exchange in your server.`);
    console.log(`🛡️  Moderation commands: !ban, !kick, !timeout, !warn`);
    console.log(`💰 Fee calculator: !fee amount type (p2p, p2c, c2p)`);
    initializeExchangeCountChannel();
});

// Initialize or update the exchange count channel
async function initializeExchangeCountChannel() {
    const guild = client.guilds.cache.first();
    if (!guild) return;

    await updateExchangeCountChannel(guild);
}

// Create or update the exchange count channel
async function updateExchangeCountChannel(guild) {
    try {
        db.get(`SELECT SUM(total_amount) as total FROM exchange_stats`, async (err, row) => {
            if (err) {
                console.error('Error fetching total exchanged:', err);
                return;
            }

            const totalExchanged = row.total || 0;
            const channelName = `💱 Total Exchanged: $${totalExchanged.toFixed(2)}`;

            let countChannel = guild.channels.cache.find(
                channel => channel.name.startsWith('💱 Total Exchanged:') && channel.type === ChannelType.GuildVoice
            );

            if (countChannel) {
                await countChannel.setName(channelName).catch(console.error);
                console.log('✅ Updated exchange count channel');
            } else {
                const position = 0;
                
                countChannel = await guild.channels.create({
                    name: channelName,
                    type: ChannelType.GuildVoice,
                    position: position,
                    permissionOverwrites: [
                        {
                            id: guild.id,
                            deny: ['Connect', 'Speak']
                        },
                        {
                            id: client.user.id,
                            allow: ['ManageChannels', 'ViewChannel']
                        }
                    ]
                });
                console.log('✅ Created exchange count channel');
            }

            db.run(
                `INSERT INTO server_stats (guild_id, total_exchanged, total_transactions) 
                 VALUES (?, ?, ?) 
                 ON CONFLICT(guild_id) 
                 DO UPDATE SET total_exchanged = ?, total_transactions = ?`,
                [guild.id, totalExchanged, await getTotalTransactions(), totalExchanged, await getTotalTransactions()]
            );
        });
    } catch (error) {
        console.error('Error updating exchange count channel:', error);
    }
}

// Get total transactions count
function getTotalTransactions() {
    return new Promise((resolve) => {
        db.get(`SELECT COUNT(*) as count FROM exchanges`, (err, row) => {
            if (err) {
                console.error('Error getting transaction count:', err);
                resolve(0);
            } else {
                resolve(row.count);
            }
        });
    });
}

// Announce exchange in history channel
async function announceExchange(guild, user, amount, currency) {
    try {
        // Look for history channel
        let historyChannel = guild.channels.cache.find(
            channel => channel.name === '📨〃hιstοry' && channel.type === ChannelType.GuildText
        );

        if (!historyChannel) {
            historyChannel = await guild.channels.create({
                name: '📨〃hιstοry',
                type: ChannelType.GuildText,
                topic: 'Exchange history and announcements',
                permissionOverwrites: [
                    {
                        id: guild.id,
                        allow: ['ViewChannel', 'ReadMessageHistory'],
                        deny: ['SendMessages']
                    },
                    {
                        id: client.user.id,
                        allow: ['SendMessages', 'ViewChannel', 'ReadMessageHistory']
                    }
                ]
            });
        }

        // Send announcement message
        await historyChannel.send(`🎉 ${user} exchanged **${currency}**! 💱`);
        
        console.log(`✅ Exchange announced in history channel for ${user.tag}`);
    } catch (error) {
        console.error('❌ Error announcing exchange:', error);
    }
}

// Fee calculator command
async function calculateFee(message, amount, feeType) {
    const feeRates = {
        'p2p': 0.08,  // 8%
        'p2c': 0.07,  // 7%
        'c2p': 0.08   // 8%
    };

    // Convert amount to number (handle both 1,50 and 1.50 formats)
    const cleanAmount = parseFloat(amount.replace(',', '.'));
    
    if (isNaN(cleanAmount)) {
        return message.reply('❌ Please provide a valid amount. Example: `!fee 1,50 p2p`');
    }

    const feeRate = feeRates[feeType.toLowerCase()];
    
    if (!feeRate) {
        return message.reply('❌ Invalid fee type. Use: `p2p`, `p2c`, or `c2p`');
    }

    const feeAmount = cleanAmount * feeRate;
    const totalAmount = cleanAmount + feeAmount;
    const feePercentage = feeRate * 100;

    const feeEmbed = new EmbedBuilder()
        .setTitle('💰 Fee Calculator')
        .setColor(0x00FF00)
        .addFields(
            { name: 'Amount', value: `$${cleanAmount.toFixed(2)}`, inline: true },
            { name: 'Fee Type', value: feeType.toUpperCase(), inline: true },
            { name: 'Fee Rate', value: `${feePercentage}%`, inline: true },
            { name: 'Fee Amount', value: `$${feeAmount.toFixed(2)}`, inline: true },
            { name: 'Total Amount', value: `$${totalAmount.toFixed(2)}`, inline: true },
            { name: 'You Send', value: `$${cleanAmount.toFixed(2)}`, inline: true },
            { name: 'You Receive', value: `$${(cleanAmount - feeAmount).toFixed(2)}`, inline: true }
        )
        .setFooter({ text: 'Fast Exchanges System' })
        .setTimestamp();

    await message.reply({ embeds: [feeEmbed] });
}

// MODERATION COMMANDS

// Ban command
async function banUser(message, target, reason = 'No reason provided') {
    if (!message.member.permissions.has(PermissionFlagsBits.BanMembers)) {
        return message.reply('❌ You need the **Ban Members** permission to use this command.');
    }

    const targetMember = message.mentions.members.first() || await message.guild.members.fetch(target).catch(() => null);
    
    if (!targetMember) {
        return message.reply('❌ User not found in this server.');
    }

    if (!targetMember.bannable) {
        return message.reply('❌ I cannot ban this user. They might have higher permissions than me.');
    }

    try {
        await targetMember.ban({ reason: reason });
        
        // Log to database
        db.run(
            `INSERT INTO moderation_logs (moderator_id, moderator_tag, action, target_id, target_tag, reason) VALUES (?, ?, ?, ?, ?, ?)`,
            [message.author.id, message.author.tag, 'ban', targetMember.id, targetMember.user.tag, reason]
        );

        const embed = new EmbedBuilder()
            .setTitle('🔨 User Banned')
            .setColor(0xFF0000)
            .addFields(
                { name: 'User', value: `${targetMember.user.tag} (${targetMember.id})`, inline: true },
                { name: 'Moderator', value: message.author.tag, inline: true },
                { name: 'Reason', value: reason, inline: false }
            )
            .setTimestamp();

        await message.reply({ embeds: [embed] });
        
    } catch (error) {
        console.error('Ban error:', error);
        message.reply('❌ There was an error banning this user.');
    }
}

// Kick command
async function kickUser(message, target, reason = 'No reason provided') {
    if (!message.member.permissions.has(PermissionFlagsBits.KickMembers)) {
        return message.reply('❌ You need the **Kick Members** permission to use this command.');
    }

    const targetMember = message.mentions.members.first() || await message.guild.members.fetch(target).catch(() => null);
    
    if (!targetMember) {
        return message.reply('❌ User not found in this server.');
    }

    if (!targetMember.kickable) {
        return message.reply('❌ I cannot kick this user. They might have higher permissions than me.');
    }

    try {
        await targetMember.kick(reason);
        
        // Log to database
        db.run(
            `INSERT INTO moderation_logs (moderator_id, moderator_tag, action, target_id, target_tag, reason) VALUES (?, ?, ?, ?, ?, ?)`,
            [message.author.id, message.author.tag, 'kick', targetMember.id, targetMember.user.tag, reason]
        );

        const embed = new EmbedBuilder()
            .setTitle('👢 User Kicked')
            .setColor(0xFFA500)
            .addFields(
                { name: 'User', value: `${targetMember.user.tag} (${targetMember.id})`, inline: true },
                { name: 'Moderator', value: message.author.tag, inline: true },
                { name: 'Reason', value: reason, inline: false }
            )
            .setTimestamp();

        await message.reply({ embeds: [embed] });
        
    } catch (error) {
        console.error('Kick error:', error);
        message.reply('❌ There was an error kicking this user.');
    }
}

// Timeout command
async function timeoutUser(message, target, duration, reason = 'No reason provided') {
    if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
        return message.reply('❌ You need the **Moderate Members** permission to use this command.');
    }

    const targetMember = message.mentions.members.first() || await message.guild.members.fetch(target).catch(() => null);
    
    if (!targetMember) {
        return message.reply('❌ User not found in this server.');
    }

    if (!targetMember.moderatable) {
        return message.reply('❌ I cannot timeout this user. They might have higher permissions than me.');
    }

    // Parse duration (e.g., "1h", "30m", "1d")
    let timeoutDuration = 0;
    const timeUnit = duration.slice(-1);
    const timeValue = parseInt(duration.slice(0, -1));

    switch (timeUnit) {
        case 'm': // minutes
            timeoutDuration = timeValue * 60 * 1000;
            break;
        case 'h': // hours
            timeoutDuration = timeValue * 60 * 60 * 1000;
            break;
        case 'd': // days
            timeoutDuration = timeValue * 24 * 60 * 60 * 1000;
            break;
        default:
            return message.reply('❌ Invalid duration format. Use: 1m, 1h, 1d (minutes, hours, days)');
    }

    // Max timeout is 28 days
    if (timeoutDuration > 28 * 24 * 60 * 60 * 1000) {
        return message.reply('❌ Timeout cannot exceed 28 days.');
    }

    try {
        await targetMember.timeout(timeoutDuration, reason);
        
        // Log to database
        db.run(
            `INSERT INTO moderation_logs (moderator_id, moderator_tag, action, target_id, target_tag, reason, duration) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [message.author.id, message.author.tag, 'timeout', targetMember.id, targetMember.user.tag, reason, duration]
        );

        const embed = new EmbedBuilder()
            .setTitle('⏰ User Timed Out')
            .setColor(0xFFFF00)
            .addFields(
                { name: 'User', value: `${targetMember.user.tag} (${targetMember.id})`, inline: true },
                { name: 'Moderator', value: message.author.tag, inline: true },
                { name: 'Duration', value: duration, inline: true },
                { name: 'Reason', value: reason, inline: false }
            )
            .setTimestamp();

        await message.reply({ embeds: [embed] });
        
    } catch (error) {
        console.error('Timeout error:', error);
        message.reply('❌ There was an error timing out this user.');
    }
}

// Warn command
async function warnUser(message, target, reason = 'No reason provided') {
    if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
        return message.reply('❌ You need the **Moderate Members** permission to use this command.');
    }

    const targetMember = message.mentions.members.first() || await message.guild.members.fetch(target).catch(() => null);
    
    if (!targetMember) {
        return message.reply('❌ User not found in this server.');
    }

    try {
        // Log to database
        db.run(
            `INSERT INTO moderation_logs (moderator_id, moderator_tag, action, target_id, target_tag, reason) VALUES (?, ?, ?, ?, ?, ?)`,
            [message.author.id, message.author.tag, 'warn', targetMember.id, targetMember.user.tag, reason]
        );

        const embed = new EmbedBuilder()
            .setTitle('⚠️ User Warned')
            .setColor(0xFFA500)
            .addFields(
                { name: 'User', value: `${targetMember.user.tag} (${targetMember.id})`, inline: true },
                { name: 'Moderator', value: message.author.tag, inline: true },
                { name: 'Reason', value: reason, inline: false }
            )
            .setTimestamp();

        await message.reply({ embeds: [embed] });

        // Try to DM the user
        try {
            const dmEmbed = new EmbedBuilder()
                .setTitle('⚠️ You have been warned')
                .setColor(0xFFA500)
                .setDescription(`You have received a warning in **${message.guild.name}**`)
                .addFields(
                    { name: 'Reason', value: reason, inline: false },
                    { name: 'Moderator', value: message.author.tag, inline: true }
                )
                .setTimestamp();

            await targetMember.send({ embeds: [dmEmbed] });
        } catch (dmError) {
            console.log('Could not DM user:', dmError);
        }
        
    } catch (error) {
        console.error('Warn error:', error);
        message.reply('❌ There was an error warning this user.');
    }
}

// Moderation logs command
async function showModLogs(message, target = null) {
    if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
        return message.reply('❌ You need the **Moderate Members** permission to use this command.');
    }

    let query = `SELECT * FROM moderation_logs WHERE target_id = ? ORDER BY created_at DESC LIMIT 10`;
    let params = [target];

    if (!target) {
        query = `SELECT * FROM moderation_logs ORDER BY created_at DESC LIMIT 10`;
        params = [];
    }

    db.all(query, params, (err, rows) => {
        if (err) {
            console.error('Error fetching mod logs:', err);
            return message.reply('❌ Error fetching moderation logs.');
        }

        if (rows.length === 0) {
            return message.reply('📝 No moderation logs found.');
        }

        const embed = new EmbedBuilder()
            .setTitle('📋 Moderation Logs')
            .setColor(0x0099FF)
            .setDescription(`Showing ${rows.length} most recent actions`);

        rows.forEach(log => {
            embed.addFields({
                name: `${log.action.toUpperCase()} - ${log.target_tag}`,
                value: `**Mod:** ${log.moderator_tag}\n**Reason:** ${log.reason}\n**When:** ${new Date(log.created_at).toLocaleString()}`,
                inline: false
            });
        });

        message.reply({ embeds: [embed] });
    });
}

// EXCHANGE SYSTEM

// Create exchange panel
async function createExchangePanel(channel) {
    const embed = new EmbedBuilder()
        .setTitle('💱 Savage Exchanges Panel')
        .setDescription('At Savage Exchanges, we make exchanges **Fast And Safe**!')
        .setColor(0x0099FF)
        .addFields(
            { name: 'What we offer:', value: '• Instant And Secure Service.\n• Active Exchange Team.\n• By opening an Exchange Ticket you accept our Server ToS' },
            { name: 'Server Stats', value: 'Check the **💱 Total Exchanged** channel above for live statistics!', inline: false }
        )
        .setFooter({ text: 'Savage Exchanges - Fast & Secure' });

    const button = new ActionRowBuilder()
        .addComponents(
            new ButtonBuilder()
                .setCustomId('start_exchange')
                .setLabel('Start Exchange')
                .setStyle(ButtonStyle.Primary)
                .setEmoji('💱')
        );

    await channel.send({ embeds: [embed], components: [button] });
}

// Show exchange form
async function showExchangeForm(interaction) {
    console.log('📝 Showing exchange form for user:', interaction.user.tag);
    
    try {
        const modal = new ModalBuilder()
            .setCustomId('exchange_form')
            .setTitle('Start Exchange');

        const sendMethod = new TextInputBuilder()
            .setCustomId('send_method')
            .setLabel('Payment Method to Send')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('PayPal, Bitcoin, Bank Transfer')
            .setMaxLength(50);

        const receiveMethod = new TextInputBuilder()
            .setCustomId('receive_method')
            .setLabel('Payment Method to Receive')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('PayPal, Bitcoin, Bank Transfer')
            .setMaxLength(50);

        const currency = new TextInputBuilder()
            .setCustomId('currency')
            .setLabel('Currency & Amount')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('USD 100, EUR 50, BTC 0.1')
            .setMaxLength(50);

        modal.addComponents(
            new ActionRowBuilder().addComponents(sendMethod),
            new ActionRowBuilder().addComponents(receiveMethod),
            new ActionRowBuilder().addComponents(currency)
        );

        await interaction.showModal(modal);
        console.log('✅ Modal shown successfully');
    } catch (error) {
        console.error('❌ Error showing modal:', error);
        await interaction.reply({ 
            content: 'There was an error opening the form. Please try again.', 
            ephemeral: true 
        });
    }
}

// Handle form submission
async function handleExchangeForm(interaction) {
    console.log('📨 Handling form submission for user:', interaction.user.tag);
    
    try {
        const sendMethod = interaction.fields.getTextInputValue('send_method');
        const receiveMethod = interaction.fields.getTextInputValue('receive_method');
        const currency = interaction.fields.getTextInputValue('currency');

        const amountMatch = currency.match(/(\d+\.?\d*)/);
        const amount = amountMatch ? parseFloat(amountMatch[1]) : 0;

        await createExchangeTicket(interaction, {
            sendMethod,
            receiveMethod,
            currency,
            amount,
            userId: interaction.user.id,
            userTag: interaction.user.tag
        });

        await interaction.reply({ 
            content: '✅ Your exchange request has been submitted! A ticket has been created.', 
            ephemeral: true 
        });

        // Update the exchange count channel
        await updateExchangeCountChannel(interaction.guild);
        
        // ANNOUNCE THE EXCHANGE IN HISTORY CHANNEL
        await announceExchange(interaction.guild, interaction.user, amount, currency);
        
    } catch (error) {
        console.error('❌ Error handling form:', error);
        await interaction.reply({ 
            content: 'There was an error processing your exchange. Please try again.', 
            ephemeral: true 
        });
    }
}

// Create ticket
async function createExchangeTicket(interaction, exchangeData) {
    console.log('🎫 Creating ticket for user:', exchangeData.userTag);
    
    try {
        const guild = interaction.guild;
        
        let category = guild.channels.cache.find(
            channel => channel.name === 'EXCHANGE TICKETS' && channel.type === ChannelType.GuildCategory
        );

        if (!category) {
            category = await guild.channels.create({
                name: 'EXCHANGE TICKETS',
                type: ChannelType.GuildCategory,
                permissionOverwrites: [
                    {
                        id: guild.id,
                        deny: ['ViewChannel']
                    }
                ]
            });
        }

        const ticketChannel = await guild.channels.create({
            name: `exchange-${interaction.user.username}-${Date.now()}`,
            type: ChannelType.GuildText,
            parent: category.id,
            permissionOverwrites: [
                {
                    id: guild.id,
                    deny: ['ViewChannel']
                },
                {
                    id: interaction.user.id,
                    allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory']
                },
                {
                    id: client.user.id,
                    allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'ManageChannels']
                }
            ]
        });

        const exchangeId = Date.now().toString();
        activeExchanges.set(exchangeId, {
            ...exchangeData,
            channelId: ticketChannel.id,
            exchangeId: exchangeId
        });

        db.run(
            `INSERT INTO exchanges (user_id, user_tag, send_method, receive_method, currency, amount) VALUES (?, ?, ?, ?, ?, ?)`,
            [exchangeData.userId, exchangeData.userTag, exchangeData.sendMethod, exchangeData.receiveMethod, exchangeData.currency, exchangeData.amount],
            async function(err) {
                if (err) {
                    console.error('Database error:', err);
                    return;
                }

                // Update stats
                db.run(
                    `INSERT INTO exchange_stats (user_id, user_tag, total_amount, exchange_count) 
                     VALUES (?, ?, ?, 1) 
                     ON CONFLICT(user_id) 
                     DO UPDATE SET total_amount = total_amount + ?, exchange_count = exchange_count + 1`,
                    [exchangeData.userId, exchangeData.userTag, exchangeData.amount, exchangeData.amount]
                );

                // Create ticket message
                const ticketEmbed = new EmbedBuilder()
                    .setTitle('💱 Exchange Ticket')
                    .setColor(0x00FF00)
                    .addFields(
                        { name: 'User', value: exchangeData.userTag, inline: true },
                        { name: 'Send Method', value: exchangeData.sendMethod, inline: true },
                        { name: 'Receive Method', value: exchangeData.receiveMethod, inline: true },
                        { name: 'Currency & Amount', value: exchangeData.currency, inline: true },
                        { name: 'Status', value: '🟡 Waiting for claim', inline: true },
                        { name: 'Exchange ID', value: exchangeId, inline: true }
                    )
                    .setFooter({ text: 'Soft Exchanges - Fast & Secure' })
                    .setTimestamp();

                const buttons = new ActionRowBuilder()
                    .addComponents(
                        new ButtonBuilder()
                            .setCustomId('claim_exchange')
                            .setLabel('Claim Exchange')
                            .setStyle(ButtonStyle.Success)
                            .setEmoji('✅'),
                        new ButtonBuilder()
                            .setCustomId('close_exchange')
                            .setLabel('Close Ticket')
                            .setStyle(ButtonStyle.Danger)
                            .setEmoji('🔒')
                    );

                await ticketChannel.send({ 
                    content: `${interaction.user}`,
                    embeds: [ticketEmbed], 
                    components: [buttons] 
                });
                
                console.log('✅ Ticket created successfully:', ticketChannel.name);
            }
        );
    } catch (error) {
        console.error('❌ Error creating ticket:', error);
    }
}

// Claim exchange
async function claimExchange(interaction) {
    console.log('✅ Claiming exchange by user:', interaction.user.tag);
    
    try {
        const message = interaction.message;
        const embed = message.embeds[0];
        
        const updatedEmbed = EmbedBuilder.from(embed)
            .spliceFields(4, 1, { name: 'Status', value: '🟢 Claimed by ' + interaction.user.tag, inline: true });

        await message.edit({ embeds: [updatedEmbed] });
        await interaction.reply({ content: `✅ Exchange claimed by ${interaction.user.tag}!` });
    } catch (error) {
        console.error('❌ Error claiming exchange:', error);
        await interaction.reply({ content: 'There was an error claiming this exchange.', ephemeral: true });
    }
}

// Close exchange
async function closeExchange(interaction) {
    console.log('🔒 Closing exchange by user:', interaction.user.tag);
    
    try {
        const message = interaction.message;
        const embed = message.embeds[0];
        
        const updatedEmbed = EmbedBuilder.from(embed)
            .spliceFields(4, 1, { name: 'Status', value: '🔴 Closed', inline: true })
            .setColor(0xFF0000);

        await message.edit({ embeds: [updatedEmbed], components: [] });
        
        await interaction.reply({ content: '✅ Ticket closed. Channel will be deleted in 5 seconds.' });

        setTimeout(async () => {
            try {
                await interaction.channel.delete();
                console.log('✅ Ticket channel deleted');
            } catch (error) {
                console.error('❌ Error deleting channel:', error);
            }
        }, 5000);
    } catch (error) {
        console.error('❌ Error closing exchange:', error);
        await interaction.reply({ content: 'There was an error closing this ticket.', ephemeral: true });
    }
}

// Leaderboard command
async function showLeaderboard(interaction) {
    db.all(`SELECT user_tag, total_amount, exchange_count FROM exchange_stats ORDER BY total_amount DESC LIMIT 10`, (err, rows) => {
        if (err) {
            console.error('Error fetching leaderboard:', err);
            return interaction.reply('❌ Error fetching leaderboard data.');
        }

        const leaderboardEmbed = new EmbedBuilder()
            .setTitle('🏆 Exchange Leaderboard')
            .setColor(0xFFD700)
            .setDescription('Top exchangers by total amount exchanged');

        if (rows.length === 0) {
            leaderboardEmbed.addFields({ name: 'No data', value: 'No exchanges have been made yet.' });
        } else {
            rows.forEach((row, index) => {
                const medal = index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : `${index + 1}.`;
                leaderboardEmbed.addFields({
                    name: `${medal} ${row.user_tag}`,
                    value: `$${row.total_amount.toFixed(2)} - ${row.exchange_count} exchanges`,
                    inline: false
                });
            });
        }

        interaction.reply({ embeds: [leaderboardEmbed] });
    });
}

// Handle interactions
client.on(Events.InteractionCreate, async interaction => {
    console.log(`🔧 Interaction received: ${interaction.customId}`);
    
    if (interaction.isButton()) {
        if (interaction.customId === 'start_exchange') {
            await showExchangeForm(interaction);
        } else if (interaction.customId === 'claim_exchange') {
            await claimExchange(interaction);
        } else if (interaction.customId === 'close_exchange') {
            await closeExchange(interaction);
        }
    } else if (interaction.isModalSubmit()) {
        if (interaction.customId === 'exchange_form') {
            await handleExchangeForm(interaction);
        }
    }
});

// Handle messages
client.on(Events.MessageCreate, async message => {
    if (message.author.bot) return;

    const args = message.content.slice(1).split(/ +/);
    const command = args.shift().toLowerCase();

    if (message.content === '!setup_exchange') {
        await createExchangePanel(message.channel);
        await message.delete();
    } else if (message.content === '!leaderboard') {
        await showLeaderboard(message);
    } else if (message.content === '!test') {
        message.reply('✅ Bot is responding to messages!');
    } 
    // FEE CALCULATOR COMMAND
    else if (command === 'fee') {
        const amount = args[0];
        const feeType = args[1];
        
        if (!amount || !feeType) {
            return message.reply('❌ Usage: `!fee amount type`\nExample: `!fee 1,50 p2p`\nTypes: p2p (8%), p2c (7%), c2p (8%)');
        }
        
        await calculateFee(message, amount, feeType);
    }
    // MODERATION COMMANDS
    else if (command === 'ban') {
        const target = args[0];
        const reason = args.slice(1).join(' ') || 'No reason provided';
        await banUser(message, target, reason);
    } else if (command === 'kick') {
        const target = args[0];
        const reason = args.slice(1).join(' ') || 'No reason provided';
        await kickUser(message, target, reason);
    } else if (command === 'timeout') {
        const target = args[0];
        const duration = args[1];
        const reason = args.slice(2).join(' ') || 'No reason provided';
        await timeoutUser(message, target, duration, reason);
    } else if (command === 'warn') {
        const target = args[0];
        const reason = args.slice(1).join(' ') || 'No reason provided';
        await warnUser(message, target, reason);
    } else if (command === 'modlogs') {
        const target = args[0] || null;
        await showModLogs(message, target);
    } else if (command === 'help') {
        const helpEmbed = new EmbedBuilder()
            .setTitle('🤖 Bot Commands')
            .setColor(0x0099FF)
            .addFields(
                { name: '💱 Exchange Commands', value: '`!setup_exchange` - Create exchange panel\n`!leaderboard` - Show exchange leaderboard', inline: false },
                { name: '💰 Fee Calculator', value: '`!fee amount type` - Calculate exchange fees\nTypes: p2p (8%), p2c (7%), c2p (8%)\nExample: `!fee 1,50 p2p`', inline: false },
                { name: '🛡️ Moderation Commands', value: '`!ban @user [reason]` - Ban a user\n`!kick @user [reason]` - Kick a user\n`!timeout @user 1h [reason]` - Timeout user (1m,1h,1d)\n`!warn @user [reason]` - Warn a user\n`!modlogs [@user]` - Show moderation logs', inline: false },
                { name: '🔧 Utility', value: '`!test` - Test if bot is working\n`!help` - Show this help menu', inline: false }
            );
        message.reply({ embeds: [helpEmbed] });
    }
});

// ADD YOUR BOT TOKEN HERE
client.login(process.env.DISCORD_TOKEN);